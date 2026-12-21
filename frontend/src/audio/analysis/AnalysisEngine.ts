import { createGlobalFeatures, PITCHED_KINDS, type AudioFeatures, type GlobalFeatures, type StemKind } from '../types'
import type { StereoTap } from '../AudioEngine'
import { clamp01, follow } from './dsp'
import { FeatureExtractor } from './FeatureExtractor'
import type { PitchRequest, PitchResponse } from './pitch.worker'
import {
  DEFAULT_STAGE_RESPONSE,
  SOUNDSTAGE_STEP,
  StereoFieldExtractor,
  type SoundstageBandLayout,
  type SoundstageFeatures,
  type StereoFrame,
} from './soundstage'

export interface AnalysisSource {
  id: string
  kind: StemKind
  analyser: AnalyserNode
  /** Stereo analysers for the Soundstage view. */
  stage?: StereoTap
}

interface StageEntry {
  tap: StereoTap
  extractor: StereoFieldExtractor
  /** Seconds of playback since this stem's last Soundstage step. */
  pending: number
  frame: StereoFrame & {
    leftDb: Float32Array<ArrayBuffer>
    rightDb: Float32Array<ArrayBuffer> | null
    sideDb: Float32Array<ArrayBuffer> | null
    leftTime: Float32Array<ArrayBuffer>
    rightTime: Float32Array<ArrayBuffer> | null
    sideTime: Float32Array<ArrayBuffer> | null
  }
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
  stage: StageEntry | null
}

/** Seconds between pitch requests per stem (pitch runs in a Web Worker). */
const PITCH_INTERVAL = 0.05

/**
 * Longest time one frame may advance the smoothing. Kept well above slow-device
 * frame times so features keep pace with the audio clock at a few frames per second.
 */
const MAX_STEP = 1

/**
 * Main-thread time the Soundstage may use per frame. Each stem reads three
 * 8192-point spectra, so at high frame rates the stems take turns (round robin)
 * instead of all running in the same frame. When frames are far apart (slow
 * devices) the budget grows with the frame time, so every stem still updates.
 */
const STAGE_BUDGET_MS = 3
const STAGE_BUDGET_SHARE = 0.15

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
  /** `performance.now()` of the latest Soundstage step. */
  stageUpdatedAt = 0
  /** Main-thread time of recent Soundstage frames (ms): reading the analysers, the extractor maths, and stems updated per frame. */
  readonly stageCost = { readMs: 0, mathMs: 0, stemsPerFrame: 0, frames: 0 }
  /**
   * The Soundstage analysis only runs while its view is shown and the music
   * plays; while paused, the last picture stays for inspection.
   */
  stageActive = false
  stagePlaying = false
  stageResponse = DEFAULT_STAGE_RESPONSE
  private stageCursor = 0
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
        stage: s.stage ? createStageEntry(s.stage, s.kind, sampleRate) : null,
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
    this.stageCursor = 0
  }

  get stemIds(): string[] {
    return this.entries.map((e) => e.id)
  }

  getFeatures(id: string): AudioFeatures | undefined {
    return this.byId.get(id)?.extractor.features
  }

  /** Soundstage features of a stem (stereo position, width, depth estimate). */
  getStage(id: string): SoundstageFeatures | undefined {
    return this.byId.get(id)?.stage?.extractor.features
  }

  /** Frequency bands shared by every stem's Soundstage analysis. */
  get stageLayout(): SoundstageBandLayout | null {
    for (const e of this.entries) if (e.stage) return e.stage.extractor.layout
    return null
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
    if (this.stageActive && this.stagePlaying) {
      for (const e of this.entries) if (e.stage) e.stage.pending += step
      this.updateStage(sensitivity, Math.max(STAGE_BUDGET_MS, step * 1000 * STAGE_BUDGET_SHARE))
    }
  }

  /**
   * Gives stems whose last Soundstage step is at least SOUNDSTAGE_STEP ago a
   * new step, in turn, until this frame's time budget is used. Each stem keeps
   * its own elapsed time, so its smoothing stays correct when it waits a frame.
   */
  private updateStage(sensitivity: number, budgetMs: number): void {
    const t0 = performance.now()
    const options = { sensitivity, response: this.stageResponse }
    const n = this.entries.length
    let readMs = 0
    let done = 0
    let next = this.stageCursor
    for (let i = 0; i < n; i++) {
      const index = (this.stageCursor + i) % n
      const s = this.entries[index].stage
      if (!s || s.pending < SOUNDSTAGE_STEP) continue
      if (done > 0 && performance.now() - t0 >= budgetMs) break
      const { tap, frame } = s
      const r0 = performance.now()
      tap.left.getFloatFrequencyData(frame.leftDb)
      tap.left.getFloatTimeDomainData(frame.leftTime)
      if (tap.right && tap.side && frame.rightDb && frame.sideDb && frame.rightTime && frame.sideTime) {
        tap.right.getFloatFrequencyData(frame.rightDb)
        tap.right.getFloatTimeDomainData(frame.rightTime)
        tap.side.getFloatFrequencyData(frame.sideDb)
        tap.side.getFloatTimeDomainData(frame.sideTime)
      }
      readMs += performance.now() - r0
      s.extractor.process(frame, Math.min(s.pending, MAX_STEP), this.entries[index].extractor.features, options)
      s.pending = 0
      done++
      next = (index + 1) % n
    }
    this.stageCursor = next
    if (done === 0) return
    this.stageUpdatedAt = performance.now()
    const total = this.stageUpdatedAt - t0
    const c = this.stageCost
    const k = c.frames === 0 ? 1 : 0.05
    c.readMs += (readMs - c.readMs) * k
    c.mathMs += (total - readMs - c.mathMs) * k
    c.stemsPerFrame += (done - c.stemsPerFrame) * k
    c.frames++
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

function createStageEntry(tap: StereoTap, kind: StemKind, sampleRate: number): StageEntry {
  const fftSize = tap.left.fftSize
  const stereo = tap.channels >= 2
  return {
    tap,
    extractor: new StereoFieldExtractor(sampleRate, fftSize, tap.channels, kind),
    pending: 0,
    frame: {
      leftDb: new Float32Array(fftSize / 2),
      rightDb: stereo ? new Float32Array(fftSize / 2) : null,
      sideDb: stereo ? new Float32Array(fftSize / 2) : null,
      leftTime: new Float32Array(fftSize),
      rightTime: stereo ? new Float32Array(fftSize) : null,
      sideTime: stereo ? new Float32Array(fftSize) : null,
    },
  }
}
