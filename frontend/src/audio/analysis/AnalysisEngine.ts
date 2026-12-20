import { createGlobalFeatures, PITCHED_KINDS, type AudioFeatures, type GlobalFeatures, type StemKind } from '../types'
import { clamp01, follow } from './dsp'
import { FeatureExtractor } from './FeatureExtractor'
import type { PitchRequest, PitchResponse } from './pitch.worker'

export interface AnalysisSource {
  id: string
  kind: StemKind
  analyser: AnalyserNode
}

interface Entry {
  id: string
  kind: StemKind
  analyser: AnalyserNode
  extractor: FeatureExtractor
  freq: Float32Array<ArrayBuffer>
  time: Float32Array<ArrayBuffer>
  pitched: boolean
  pitchPending: boolean
  pitchTimer: number
}

/** Seconds between pitch requests per stem (pitch runs in a Web Worker). */
const PITCH_INTERVAL = 0.05

/**
 * Longest time one frame may advance the smoothing. Kept well above slow-device
 * frame times so features keep pace with the audio clock at a few frames per second.
 */
const MAX_STEP = 1

/**
 * Runs one independent analysis pipeline per stem once per animation frame and
 * derives global (whole-song) features. Spectrum data comes from native
 * AnalyserNodes; pitch estimation is offloaded to a Web Worker so it never
 * blocks rendering or the audio thread.
 */
export class AnalysisEngine {
  readonly global: GlobalFeatures = createGlobalFeatures()
  /** `performance.now()` of the latest update, so diagnostics can tell how fresh the features are. */
  updatedAt = 0
  private entries: Entry[] = []
  private readonly byId = new Map<string, Entry>()
  private worker: Worker | null = null
  private workerUnavailable = false
  private seq = 0
  private midIntensity = 0
  private sinceClimax = 99
  private generation = 0

  attach(sources: AnalysisSource[], sampleRate: number): void {
    this.detach()
    this.generation++
    for (const s of sources) {
      const fftSize = s.analyser.fftSize
      const entry: Entry = {
        id: s.id,
        kind: s.kind,
        analyser: s.analyser,
        extractor: new FeatureExtractor(sampleRate, fftSize),
        freq: new Float32Array(fftSize / 2),
        time: new Float32Array(fftSize),
        pitched: PITCHED_KINDS.has(s.kind),
        pitchPending: false,
        pitchTimer: 0,
      }
      this.entries.push(entry)
      this.byId.set(s.id, entry)
    }
  }

  detach(): void {
    this.entries = []
    this.byId.clear()
    Object.assign(this.global, createGlobalFeatures())
    this.midIntensity = 0
    this.sinceClimax = 99
  }

  get stemIds(): string[] {
    return this.entries.map((e) => e.id)
  }

  getFeatures(id: string): AudioFeatures | undefined {
    return this.byId.get(id)?.extractor.features
  }

  /** Advances all stem pipelines by one frame. `dt` is in seconds. */
  update(dt: number, sensitivity: number): void {
    this.updatedAt = performance.now()
    const step = Math.min(Math.max(dt, 0), MAX_STEP)
    for (const e of this.entries) {
      e.analyser.getFloatFrequencyData(e.freq)
      e.analyser.getFloatTimeDomainData(e.time)
      e.extractor.process(e.freq, e.time, step, sensitivity)
      if (e.pitched) this.maybeRequestPitch(e, step)
    }
    this.updateGlobal(step)
  }

  private updateGlobal(dt: number): void {
    const g = this.global
    let sumSq = 0
    let max = 0
    for (const e of this.entries) {
      const l = e.extractor.features.level
      sumSq += l * l
      if (l > max) max = l
    }
    const n = this.entries.length
    const rmsLevel = n > 0 ? Math.sqrt(sumSq / n) : 0
    const target = clamp01(Math.max(rmsLevel * 1.15, max * 0.8))
    g.intensity = follow(g.intensity, target, dt, 0.08, 0.4)
    this.midIntensity = follow(this.midIntensity, g.intensity, dt, 0.8, 0.8)
    g.longIntensity = follow(g.longIntensity, g.intensity, dt, 6, 6)
    g.crescendo = follow(g.crescendo, clamp01((this.midIntensity - g.longIntensity) * 4), dt, 0.3, 0.8)
    const loud = clamp01((this.midIntensity - 0.12) / 0.25)
    g.quiet = follow(g.quiet, 1 - loud, dt, 0.6, 0.6)
    this.sinceClimax += dt
    g.climax = false
    if (g.crescendo > 0.4 && g.intensity > 0.55 && this.sinceClimax > 6) {
      g.climax = true
      g.climaxPulse = 1
      this.sinceClimax = 0
    } else {
      g.climaxPulse *= Math.exp(-dt / 1.2)
    }
  }

  private maybeRequestPitch(e: Entry, dt: number): void {
    e.pitchTimer += dt
    // A lost worker reply must not block pitch updates forever.
    if (e.pitchPending && e.pitchTimer > 0.5) e.pitchPending = false
    if (e.pitchPending || e.pitchTimer < PITCH_INTERVAL) return
    if (e.extractor.features.level < 0.08) return
    const worker = this.ensureWorker()
    if (!worker) return
    e.pitchTimer = 0
    e.pitchPending = true
    const samples = new Float32Array(e.time)
    const request: PitchRequest = {
      id: `${this.generation}:${e.id}`,
      seq: ++this.seq,
      samples,
      sampleRate: e.extractor.sampleRate,
    }
    worker.postMessage(request, [samples.buffer])
  }

  private ensureWorker(): Worker | null {
    if (this.worker || this.workerUnavailable) return this.worker
    if (typeof Worker === 'undefined') {
      this.workerUnavailable = true
      return null
    }
    try {
      this.worker = new Worker(new URL('./pitch.worker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (event: MessageEvent<PitchResponse>) => this.onPitch(event.data)
      this.worker.onerror = () => {
        this.workerUnavailable = true
        this.worker?.terminate()
        this.worker = null
      }
    } catch {
      this.workerUnavailable = true
      this.worker = null
    }
    return this.worker
  }

  private onPitch(response: PitchResponse): void {
    const sep = response.id.indexOf(':')
    const generation = Number(response.id.slice(0, sep))
    const entry = this.byId.get(response.id.slice(sep + 1))
    if (!entry || generation !== this.generation) return
    entry.pitchPending = false
    entry.extractor.applyPitch({ hz: response.hz, confidence: response.confidence })
  }

  dispose(): void {
    this.detach()
    this.worker?.terminate()
    this.worker = null
  }
}
