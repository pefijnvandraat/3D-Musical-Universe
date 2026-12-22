import { SOUNDSTAGE_FFT_SIZE } from './analysis/soundstage'
import type { LoadedStem, StemDescriptor, StemKind } from './types'

export type EngineState = 'empty' | 'ready' | 'playing' | 'paused' | 'ended' | 'live'

export interface MixSetting {
  muted: boolean
  solo: boolean
}

export interface ScheduledStart {
  id: string
  /** AudioContext time at which the source starts. */
  when: number
  /** Position in the track (seconds) the source starts from. */
  offset: number
}

export interface EngineDebugInfo {
  state: EngineState
  stemCount: number
  activeSources: number
  contextState: string
  sampleRate: number
  currentTime: number
  duration: number
  lastStart: ScheduledStart[]
  gainTargets: Record<string, number>
  /** Channels of each stem's audio (1 = mono file); the Soundstage reads stereo position only from 2. */
  channels: Record<string, number>
  /** Decoded audio buffers still in memory (drops only after the browser frees them). */
  liveBuffers: number | null
  /** The live input, when one is analysed. It is never connected to the speakers. */
  liveInput: { channels: number | null; tapChannels: number; monitored: false } | null
}

/** Latest live input levels in dBFS (-160 for silence). `right` is null for a mono input. */
export interface LiveLevels {
  leftDb: number
  rightDb: number | null
  peakDb: number
}

export interface AnalyserEntry {
  id: string
  kind: StemKind
  analyser: AnalyserNode
  stage: StereoTap
}

/**
 * Stereo analysers for the Soundstage view, tapped before the mute gain like
 * the main analyser. Stereo buffers get left, right and side (L-R)/2
 * analysers; mono buffers only a left one.
 */
export interface StereoTap {
  channels: number
  left: AnalyserNode
  right: AnalyserNode | null
  side: AnalyserNode | null
  /** Node the source connects to. */
  input: AudioNode
  /** Every node owned by the tap, disconnected on unload. */
  nodes: AudioNode[]
}

interface InternalStem {
  desc: StemDescriptor
  buffer: AudioBuffer
  gain: GainNode
  analyser: AnalyserNode
  stage: StereoTap
  source: AudioBufferSourceNode | null
  target: number
}

interface LiveStem {
  desc: StemDescriptor
  source: MediaStreamAudioSourceNode
  /** Copies a mono input to both sides when the browser does not report the channel count. */
  upmix: GainNode | null
  analyser: AnalyserNode
  stage: StereoTap
  channels: number | null
  levelBuffer: Float32Array<ArrayBuffer>
}

/** Samples (about 45 ms) behind the live level meters. */
const LEVEL_SAMPLES = 2048

function rmsAndPeakDb(data: Float32Array, from: number): { rms: number; peak: number } {
  let sum = 0
  let peak = 0
  for (let i = from; i < data.length; i++) {
    const v = data[i]
    sum += v * v
    const a = Math.abs(v)
    if (a > peak) peak = a
  }
  const n = data.length - from
  const toDb = (x: number) => (x > 1e-8 ? 20 * Math.log10(x) : -160)
  return { rms: toDb(n > 0 ? Math.sqrt(sum / n) : 0), peak: toDb(peak) }
}

type Listener = (state: EngineState) => void

/** Scheduling look-ahead so every stem starts on exactly the same sample. */
export const START_LOOKAHEAD = 0.06
export const ANALYSER_FFT_SIZE = 2048

function configureAnalyser(analyser: AnalyserNode, fftSize: number): AnalyserNode {
  analyser.fftSize = fftSize
  analyser.smoothingTimeConstant = 0
  analyser.minDecibels = -100
  analyser.maxDecibels = -10
  return analyser
}

export function createStereoTap(ctx: BaseAudioContext, channels: number): StereoTap {
  const left = configureAnalyser(ctx.createAnalyser(), SOUNDSTAGE_FFT_SIZE)
  if (channels < 2) return { channels: 1, left, right: null, side: null, input: left, nodes: [left] }
  const splitter = ctx.createChannelSplitter(2)
  const right = configureAnalyser(ctx.createAnalyser(), SOUNDSTAGE_FFT_SIZE)
  const side = configureAnalyser(ctx.createAnalyser(), SOUNDSTAGE_FFT_SIZE)
  const plus = ctx.createGain()
  const minus = ctx.createGain()
  plus.gain.value = 0.5
  minus.gain.value = -0.5
  splitter.connect(left, 0)
  splitter.connect(right, 1)
  splitter.connect(plus, 0)
  splitter.connect(minus, 1)
  plus.connect(side)
  minus.connect(side)
  return { channels: 2, left, right, side, input: splitter, nodes: [splitter, left, right, side, plus, minus] }
}

/** Effective gain of a stem given its mute/solo state. Mute always wins. */
export function mixGain(setting: MixSetting | undefined, anySolo: boolean): number {
  if (!setting) return 1
  if (setting.muted) return 0
  if (anySolo && !setting.solo) return 0
  return 1
}

/**
 * Multi-stem playback engine built on the Web Audio API.
 *
 * All stems are decoded into AudioBuffers and started with the same
 * `start(when, offset)` call, which makes them sample-accurately synchronized.
 * The AudioContext clock is the single authoritative timeline: the playback
 * position is always derived from `context.currentTime`, never from frame
 * counting, so visuals cannot drift from the audio.
 *
 * Graph per stem:  source ──► analyser            (pre-mute tap for visuals)
 *                         ├─► stereo tap          (pre-mute left/right/side analysers for the Soundstage)
 *                         └─► stemGain ─► master ─► destination
 *
 * Live input:      stream source ──► analyser and stereo tap only. It never
 * reaches the destination, so it is not played through the speakers, and its
 * clock is the time since the input started.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private stems: InternalStem[] = []
  private live: LiveStem | null = null
  private liveStartCtxTime = 0
  private state: EngineState = 'empty'
  private startCtxTime = 0
  private startOffset = 0
  private pausedAt = 0
  private durationSec = 0
  private volume = 0.8
  private readonly mix = new Map<string, MixSetting>()
  private readonly listeners = new Set<Listener>()
  private lastStart: ScheduledStart[] = []
  private playToken = 0
  private liveBuffers = 0
  private readonly tracked = new WeakSet<AudioBuffer>()
  private readonly finalizer =
    typeof FinalizationRegistry === 'undefined'
      ? null
      : new FinalizationRegistry<number>(() => {
          this.liveBuffers--
        })

  constructor(
    private readonly contextFactory: () => AudioContext = () => new AudioContext({ latencyHint: 'interactive' }),
  ) {}

  /** Lazily created so the context is only made after a user gesture. */
  get context(): AudioContext {
    if (!this.ctx) {
      this.ctx = this.contextFactory()
      this.master = this.ctx.createGain()
      this.master.gain.value = this.volume
      this.master.connect(this.ctx.destination)
    }
    return this.ctx
  }

  get hasContext(): boolean {
    return this.ctx !== null
  }

  get duration(): number {
    return this.durationSec
  }

  getState(): EngineState {
    return this.state
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.context.decodeAudioData(data)
  }

  createBuffer(channels: Float32Array[], sampleRate: number): AudioBuffer {
    const buffer = this.context.createBuffer(channels.length, channels[0].length, sampleRate)
    channels.forEach((data, i) => buffer.copyToChannel(data as Float32Array<ArrayBuffer>, i))
    return buffer
  }

  /** Replaces the current track. Previous nodes and buffers are released. */
  load(stems: LoadedStem[]): void {
    this.unload()
    if (stems.length === 0) return
    const ctx = this.context
    for (const s of stems) {
      this.track(s.buffer)
      const gain = ctx.createGain()
      gain.connect(this.master as GainNode)
      const analyser = configureAnalyser(ctx.createAnalyser(), ANALYSER_FFT_SIZE)
      this.stems.push({
        desc: { id: s.id, kind: s.kind, label: s.label },
        buffer: s.buffer,
        gain,
        analyser,
        stage: createStereoTap(ctx, s.buffer.numberOfChannels >= 2 ? 2 : 1),
        source: null,
        target: 1,
      })
      this.mix.set(s.id, { muted: false, solo: false })
    }
    this.durationSec = Math.max(...stems.map((s) => s.buffer.duration))
    this.pausedAt = 0
    this.startOffset = 0
    this.applyGains(true)
    this.setState('ready')
  }

  unload(): void {
    this.stopSources()
    for (const s of this.stems) {
      s.gain.disconnect()
      s.analyser.disconnect()
      for (const node of s.stage.nodes) node.disconnect()
    }
    this.stems = []
    this.releaseLive()
    this.mix.clear()
    this.durationSec = 0
    this.pausedAt = 0
    this.startOffset = 0
    this.lastStart = []
    if (this.state !== 'empty') this.setState('empty')
  }

  /**
   * Replaces the current track with a live input. The stream feeds only the
   * analysers, so it is analysed without being played back (no echo or
   * feedback). `channels` is what the browser reports; when it is unknown the
   * input is up-mixed so a mono signal shows as centred instead of hard left.
   * Stopping the stream's tracks is the caller's job.
   */
  loadLive(stream: MediaStream, channels: number | null, desc: StemDescriptor): void {
    this.unload()
    const ctx = this.context
    const source = ctx.createMediaStreamSource(stream)
    const analyser = configureAnalyser(ctx.createAnalyser(), ANALYSER_FFT_SIZE)
    const stage = createStereoTap(ctx, channels === 1 ? 1 : 2)
    let upmix: GainNode | null = null
    source.connect(analyser)
    if (channels === null) {
      upmix = ctx.createGain()
      upmix.channelCount = 2
      upmix.channelCountMode = 'explicit'
      upmix.channelInterpretation = 'speakers'
      source.connect(upmix)
      upmix.connect(stage.input)
    } else {
      source.connect(stage.input)
    }
    this.live = {
      desc,
      source,
      upmix,
      analyser,
      stage,
      channels,
      levelBuffer: new Float32Array(SOUNDSTAGE_FFT_SIZE),
    }
    this.liveStartCtxTime = ctx.currentTime
    this.setState('live')
  }

  get isLive(): boolean {
    return this.live !== null
  }

  /** Current live input levels from the stereo tap, or null when nothing live is loaded. */
  liveLevels(): LiveLevels | null {
    const live = this.live
    if (!live) return null
    const buf = live.levelBuffer
    const from = buf.length - LEVEL_SAMPLES
    live.stage.left.getFloatTimeDomainData(buf)
    const left = rmsAndPeakDb(buf, from)
    let right: { rms: number; peak: number } | null = null
    if (live.stage.right) {
      live.stage.right.getFloatTimeDomainData(buf)
      right = rmsAndPeakDb(buf, from)
    }
    return { leftDb: left.rms, rightDb: right ? right.rms : null, peakDb: Math.max(left.peak, right?.peak ?? -160) }
  }

  private releaseLive(): void {
    const live = this.live
    if (!live) return
    this.live = null
    live.source.disconnect()
    live.upmix?.disconnect()
    live.analyser.disconnect()
    for (const node of live.stage.nodes) node.disconnect()
  }

  get analysers(): AnalyserEntry[] {
    const entries = this.stems.map((s) => ({ id: s.desc.id, kind: s.desc.kind, analyser: s.analyser, stage: s.stage }))
    if (this.live) entries.push({ id: this.live.desc.id, kind: this.live.desc.kind, analyser: this.live.analyser, stage: this.live.stage })
    return entries
  }

  get stemDescriptors(): StemDescriptor[] {
    const descs = this.stems.map((s) => s.desc)
    if (this.live) descs.push(this.live.desc)
    return descs
  }

  async play(): Promise<void> {
    if (this.state === 'empty' || this.state === 'playing' || this.state === 'live') return
    const ctx = this.context
    if (ctx.state !== 'running') await ctx.resume()
    // The track may have been unloaded or started elsewhere while resuming.
    const after = this.getState()
    if (after === 'empty' || after === 'playing' || after === 'live') return
    if (this.state === 'ended' || this.pausedAt >= this.durationSec - 0.01) this.pausedAt = 0
    this.startSources(this.pausedAt)
    this.setState('playing')
  }

  pause(): void {
    if (this.state !== 'playing') return
    this.pausedAt = this.getCurrentTime()
    this.stopSources()
    this.setState('paused')
  }

  async togglePlay(): Promise<void> {
    if (this.state === 'playing') this.pause()
    else await this.play()
  }

  seek(time: number): void {
    if (this.state === 'empty' || this.state === 'live') return
    const t = Math.min(Math.max(time, 0), this.durationSec)
    if (this.state === 'playing') {
      this.stopSources()
      this.startSources(t)
    } else {
      this.pausedAt = t
      if (this.state === 'ended') this.setState('paused')
    }
  }

  async restart(): Promise<void> {
    if (this.state === 'empty' || this.state === 'live') return
    this.seek(0)
    if (this.state !== 'playing') await this.play()
  }

  setVolume(volume: number): void {
    this.volume = Math.min(Math.max(volume, 0), 1)
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02)
  }

  getVolume(): number {
    return this.volume
  }

  setMix(settings: Record<string, MixSetting>): void {
    for (const [id, setting] of Object.entries(settings)) {
      if (this.mix.has(id)) this.mix.set(id, { muted: setting.muted, solo: setting.solo })
    }
    this.applyGains(false)
  }

  /** Authoritative playback position in seconds, derived from the audio clock. For live input: time since it started. */
  getCurrentTime(): number {
    if (this.state === 'live' && this.ctx) return Math.max(0, this.ctx.currentTime - this.liveStartCtxTime)
    if (this.state === 'playing' && this.ctx) {
      const elapsed = Math.max(0, this.ctx.currentTime - this.startCtxTime)
      return Math.min(this.startOffset + elapsed, this.durationSec)
    }
    return this.pausedAt
  }

  debugInfo(): EngineDebugInfo {
    const gainTargets: Record<string, number> = {}
    const channels: Record<string, number> = {}
    for (const s of this.stems) {
      gainTargets[s.desc.id] = s.target
      channels[s.desc.id] = s.stage.channels
    }
    const live = this.live
    if (live) channels[live.desc.id] = live.stage.channels
    return {
      state: this.state,
      stemCount: this.stems.length + (live ? 1 : 0),
      activeSources: this.stems.filter((s) => s.source !== null).length,
      contextState: this.ctx?.state ?? 'none',
      sampleRate: this.ctx?.sampleRate ?? 0,
      currentTime: this.getCurrentTime(),
      duration: this.durationSec,
      lastStart: this.lastStart.map((s) => ({ ...s })),
      gainTargets,
      channels,
      liveBuffers: this.finalizer ? this.liveBuffers : null,
      liveInput: live ? { channels: live.channels, tapChannels: live.stage.channels, monitored: false } : null,
    }
  }

  private track(buffer: AudioBuffer): void {
    if (!this.finalizer || typeof buffer !== 'object' || this.tracked.has(buffer)) return
    this.tracked.add(buffer)
    this.liveBuffers++
    this.finalizer.register(buffer, 0)
  }

  async dispose(): Promise<void> {
    this.unload()
    this.listeners.clear()
    if (this.ctx) {
      const ctx = this.ctx
      this.ctx = null
      this.master = null
      await ctx.close()
    }
  }

  private applyGains(immediate: boolean): void {
    let anySolo = false
    for (const m of this.mix.values()) if (m.solo) anySolo = true
    const now = this.ctx?.currentTime ?? 0
    for (const s of this.stems) {
      s.target = mixGain(this.mix.get(s.desc.id), anySolo)
      if (immediate) s.gain.gain.value = s.target
      else s.gain.gain.setTargetAtTime(s.target, now, 0.015)
    }
  }

  private startSources(offset: number): void {
    const ctx = this.context
    const when = ctx.currentTime + START_LOOKAHEAD
    const token = ++this.playToken
    this.lastStart = []
    let longest: InternalStem | null = null
    for (const s of this.stems) {
      const source = ctx.createBufferSource()
      source.buffer = s.buffer
      source.connect(s.analyser)
      source.connect(s.stage.input)
      source.connect(s.gain)
      source.start(when, Math.min(offset, s.buffer.duration))
      s.source = source
      this.lastStart.push({ id: s.desc.id, when, offset })
      if (!longest || s.buffer.duration > longest.buffer.duration) longest = s
    }
    if (longest?.source) {
      longest.source.onended = () => {
        if (token !== this.playToken || this.state !== 'playing') return
        this.stopSources()
        this.pausedAt = this.durationSec
        this.setState('ended')
      }
    }
    this.startCtxTime = when
    this.startOffset = offset
  }

  private stopSources(): void {
    this.playToken++
    for (const s of this.stems) {
      const source = s.source
      if (!source) continue
      source.onended = null
      try {
        source.stop()
      } catch {
        // Source was never started or already stopped.
      }
      source.disconnect()
      s.source = null
    }
  }

  private setState(state: EngineState): void {
    this.state = state
    for (const l of this.listeners) l(state)
  }
}
