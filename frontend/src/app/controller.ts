import {
  ApiError,
  cancelTrack,
  downloadStem,
  getHealth,
  getTrack,
  uploadTrack,
  type HealthDto,
  type TrackDto,
} from '../api/separationApi'
import { AnalysisEngine } from '../audio/analysis/AnalysisEngine'
import { AudioEngine } from '../audio/AudioEngine'
import { generateDemoSong } from '../audio/demo/demoSong'
import { renderDemoStereo } from '../audio/demo/stereoMix'
import { titleFromFileName, validateAudioFile } from '../audio/fileValidation'
import {
  LiveCapture,
  browserEnvironment,
  describeCaptureError,
  describeChannels,
  listInputs,
  liveSupportProblem,
  type LiveEnvironment,
  type LiveSession,
} from '../audio/live/LiveCapture'
import { STEM_LABELS, toStemKind, type LoadedStem, type StemDescriptor } from '../audio/types'
import { useLiveStore } from '../state/liveStore'
import { usePlayerStore, type TrackInfo } from '../state/playerStore'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore } from '../state/stemsStore'
import { useUiStore } from '../state/uiStore'
import { probeNames, readProbe, registerProbe } from './diagnostics'

export const audioEngine = new AudioEngine()
export const analysisEngine = new AnalysisEngine()

let activeLoad: AbortController | null = null
let initialized = false
let loadCount = 0

const ui = () => useUiStore.getState()
const live = () => useLiveStore.getState()

function beginLoad(): AbortController {
  stopLive({ quiet: true })
  activeLoad?.abort()
  activeLoad = new AbortController()
  return activeLoad
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true },
    )
  })
}

const nextPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)))

export async function refreshBackendHealth(): Promise<HealthDto | null> {
  const health = await getHealth()
  ui().setBackend(health ? 'online' : 'offline', health)
  return health
}

/** Installs decoded stems as the current track and wires up analysis. */
function installTrack(stems: LoadedStem[], info: TrackInfo): void {
  audioEngine.load(stems)
  analysisEngine.attach(audioEngine.analysers, audioEngine.context.sampleRate)
  useStemsStore.getState().setStems(stems.map(({ id, kind, label }) => ({ id, kind, label })))
  usePlayerStore.getState().setTrack(info, audioEngine.duration)
  loadCount++
  ui().resetJob()
  ui().announce(`${info.title} is ready with ${stems.length} ${stems.length === 1 ? 'component' : 'components'}. Press play to start.`)
}

export async function loadDemo(): Promise<void> {
  const ctl = beginLoad()
  ui().setJob({
    phase: 'generating',
    progress: null,
    stage: 'Generating synthetic demo signals',
    fileName: null,
    error: null,
    trackId: null,
    canCancel: false,
  })
  await nextPaint()
  if (ctl.signal.aborted) return
  const sampleRate = audioEngine.context.sampleRate
  const song = generateDemoSong({ sampleRate })
  const stereo = renderDemoStereo(song)
  const stems: LoadedStem[] = song.stems.map((s) => {
    const placed = stereo.get(s.kind)
    return {
      id: s.id,
      kind: s.kind,
      label: s.label,
      buffer: audioEngine.createBuffer(placed ? [placed.left, placed.right] : [s.samples], song.sampleRate),
    }
  })
  installTrack(stems, {
    title: 'Demo signals',
    source: 'demo',
    detail: 'Synthetic test signals - 6 instruments, no AI separation',
  })
}

/** Entry point for an uploaded file: separate with AI, or fall back to the full mix. */
export async function openFile(file: File): Promise<void> {
  const validation = validateAudioFile(file)
  if (!validation.ok) {
    ui().pushToast('error', validation.message)
    ui().announce(validation.message)
    return
  }
  const ctl = beginLoad()
  ui().setJob({
    phase: 'checking',
    progress: null,
    stage: 'Connecting to the AI separation service',
    fileName: file.name,
    error: null,
    trackId: null,
    canCancel: true,
  })
  const health = await refreshBackendHealth()
  if (ctl.signal.aborted) return
  if (!health || !health.demucs_available) {
    const reason = health
      ? 'The AI separation model is not installed on the server'
      : 'The AI separation service is not running'
    await loadFullMix(file, ctl.signal, reason)
    return
  }
  try {
    ui().setJob({ phase: 'uploading', progress: 0, stage: 'Uploading' })
    const model = ui().selectedModel ?? health.default_model
    let track = await uploadTrack(file, model, (p) => ui().setJob({ progress: p }), ctl.signal)
    ui().setJob({ trackId: track.id })
    track = await waitForSeparation(track, ctl.signal)
    await loadSeparatedTrack(track, ctl.signal)
  } catch (err) {
    if (isAbort(err) || ctl.signal.aborted) return
    failJob(err)
  }
}

async function waitForSeparation(initial: TrackDto, signal: AbortSignal): Promise<TrackDto> {
  let track = initial
  for (;;) {
    if (track.status === 'completed') return track
    if (track.status === 'failed') throw new ApiError(track.error ?? 'Separation failed.', 500)
    if (track.status === 'cancelled') throw new DOMException('Cancelled', 'AbortError')
    if (track.status === 'queued') {
      ui().setJob({ phase: 'queued', progress: null, stage: track.stage || 'Waiting for the AI model' })
    } else {
      ui().setJob({ phase: 'separating', progress: track.progress, stage: track.stage || 'Separating instruments' })
    }
    await sleep(800, signal)
    track = await getTrack(track.id, signal)
  }
}

async function loadSeparatedTrack(track: TrackDto, signal: AbortSignal): Promise<void> {
  ui().setJob({
    phase: 'downloading',
    progress: 0,
    stage: `Downloading ${track.stems.length} separated stems`,
    trackId: track.id,
    canCancel: true,
  })
  const loaded = new Array<number>(track.stems.length).fill(0)
  const totals = new Array<number>(track.stems.length).fill(1)
  const buffers = await Promise.all(
    track.stems.map((stem, i) =>
      downloadStem(
        stem.url,
        (l, t) => {
          loaded[i] = l
          totals[i] = t
          const sumL = loaded.reduce((a, b) => a + b, 0)
          const sumT = totals.reduce((a, b) => a + b, 0)
          ui().setJob({ progress: sumT > 0 ? sumL / sumT : null })
        },
        signal,
      ),
    ),
  )
  if (signal.aborted) return
  ui().setJob({ phase: 'decoding', progress: null, stage: 'Preparing audio for playback', canCancel: false })
  const decoded = await Promise.all(buffers.map((b) => audioEngine.decode(b)))
  if (signal.aborted) return
  const stems: LoadedStem[] = track.stems.map((s, i) => {
    const kind = toStemKind(s.kind)
    return { id: s.name, kind, label: s.label || STEM_LABELS[kind], buffer: decoded[i] }
  })
  const modelLabel = ui().health?.models.find((m) => m.id === track.model)?.label ?? track.model
  installTrack(stems, {
    title: track.title,
    source: 'separated',
    detail: `AI separated - ${stems.length} stems - ${modelLabel}${track.cached ? ' (from cache)' : ''}`,
    trackId: track.id,
  })
  for (const f of track.folded) {
    ui().pushToast('info', f.reason)
  }
}

async function loadFullMix(file: File, signal: AbortSignal, reason: string): Promise<void> {
  try {
    ui().setJob({ phase: 'decoding', progress: null, stage: 'Decoding the full mix in the browser', canCancel: false })
    const data = await file.arrayBuffer()
    const buffer = await audioEngine.decode(data)
    if (signal.aborted) return
    installTrack([{ id: 'mix', kind: 'mix', label: STEM_LABELS.mix, buffer }], {
      title: titleFromFileName(file.name),
      source: 'mix',
      detail: 'Full mix - instruments not separated',
    })
    ui().pushToast(
      'info',
      `${reason}, so the song is shown as one combined visual. Start the backend to see each instrument separately.`,
    )
  } catch (err) {
    if (isAbort(err)) return
    failJob(new Error(`Your browser could not decode "${file.name}". Try converting it to MP3 or WAV.`))
  }
}

export async function loadCachedTrack(id: string): Promise<void> {
  const ctl = beginLoad()
  try {
    ui().setJob({ phase: 'checking', progress: null, stage: 'Opening separated track', error: null, canCancel: true })
    const track = await getTrack(id, ctl.signal)
    const ready = await waitForSeparation(track, ctl.signal)
    await loadSeparatedTrack(ready, ctl.signal)
  } catch (err) {
    if (isAbort(err) || ctl.signal.aborted) return
    failJob(err)
  }
}

export async function cancelProcessing(): Promise<void> {
  const { trackId, phase } = ui().job
  activeLoad?.abort()
  activeLoad = null
  if (trackId && (phase === 'queued' || phase === 'separating' || phase === 'uploading')) {
    try {
      await cancelTrack(trackId)
    } catch {
      // The server may already have finished; nothing else to do.
    }
  }
  ui().resetJob()
  ui().announce('Processing cancelled.')
}

function failJob(err: unknown): void {
  const message = err instanceof Error ? err.message : 'Something went wrong while loading the track.'
  ui().setJob({ phase: 'error', error: message, progress: null, canCancel: false })
  ui().pushToast('error', message)
  ui().announce(message)
}

export function dismissJobError(): void {
  ui().resetJob()
}

// Transport -----------------------------------------------------------------

export function togglePlay(): Promise<void> {
  return audioEngine.togglePlay()
}

export function seek(seconds: number): void {
  audioEngine.seek(seconds)
}

export function seekBy(delta: number): void {
  audioEngine.seek(audioEngine.getCurrentTime() + delta)
}

export function restart(): Promise<void> {
  return audioEngine.restart()
}

export function setVolume(volume: number): void {
  audioEngine.setVolume(volume)
  usePlayerStore.getState().setVolume(volume)
}

// Live input ----------------------------------------------------------------

const LIVE_STEM: StemDescriptor = { id: 'live', kind: 'mix', label: 'Live input' }
const liveEnvironment: () => LiveEnvironment = browserEnvironment
let watchingDevices = false

const capture = new LiveCapture(() => liveEnvironment(), {
  onEnded: (session) => {
    clearLiveTrack()
    const message = `The live input "${session.label}" stopped. It may have been unplugged or switched off. Reconnect it and press Start, or choose another input.`
    live().setDisconnected(message)
    reportLiveProblem(message)
    void refreshLiveDevices()
  },
  onMuteChange: (_session, muted) => {
    live().setMuted(muted)
    ui().announce(
      muted
        ? 'The system paused the live input. No sound arrives until it resumes.'
        : 'The live input receives sound again.',
    )
  },
})

/** Why live input cannot work in this browser, or null when it can. */
export function liveUnsupportedReason(): string | null {
  return liveSupportProblem(liveEnvironment())?.message ?? null
}

/** The dialog shows live-input problems itself; when it is closed they appear as a message. */
function reportLiveProblem(message: string): void {
  if (live().dialogOpen) return
  ui().pushToast('error', message)
  ui().announce(message)
}

function clearLiveTrack(): void {
  if (!audioEngine.isLive) return
  audioEngine.unload()
  analysisEngine.detach()
  useStemsStore.getState().setStems([])
  usePlayerStore.getState().setTrack(null, 0)
}

function watchDevices(): void {
  if (watchingDevices) return
  const devices = liveEnvironment().devices
  if (typeof devices?.addEventListener !== 'function') return
  watchingDevices = true
  devices.addEventListener('devicechange', () => void refreshLiveDevices())
}

/**
 * Inputs are listed only after the user opens the live input dialog, and
 * their names only appear once access is allowed.
 */
export async function refreshLiveDevices(): Promise<void> {
  const { inputs, labelled } = await listInputs(liveEnvironment().devices)
  live().setDevices(inputs, labelled)
}

export function openLiveDialog(): void {
  live().setDialogOpen(true)
  watchDevices()
  void refreshLiveDevices()
}

export function closeLiveDialog(): void {
  live().setDialogOpen(false)
}

/**
 * Starts the live input, or switches to the selected input while one is
 * running. Call it from the Start click: the audio context resumes inside the
 * click, and the browser asks for permission only now.
 */
export async function startLive(): Promise<void> {
  const problem = liveSupportProblem(liveEnvironment())
  if (problem) {
    live().setError(problem.kind, problem.message)
    reportLiveProblem(problem.message)
    return
  }
  const deviceId = live().selectedDeviceId
  const ctx = audioEngine.context
  const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume().catch(() => undefined)
  watchDevices()
  live().setRequesting()
  let session: LiveSession | null
  try {
    session = await capture.open(deviceId)
  } catch (err) {
    const error = describeCaptureError(err, deviceId !== '')
    // When switching, the previous input was already released.
    clearLiveTrack()
    live().setError(error.kind, error.message)
    reportLiveProblem(error.message)
    return
  }
  if (!session) return
  await resumed
  if (capture.session !== session) return
  // The live input replaces whatever was loading or playing.
  activeLoad?.abort()
  activeLoad = null
  audioEngine.loadLive(session.stream, session.channels, LIVE_STEM)
  analysisEngine.attach(audioEngine.analysers, ctx.sampleRate)
  useStemsStore.getState().setStems([{ ...LIVE_STEM }])
  usePlayerStore
    .getState()
    .setTrack({ title: 'Live input', source: 'live', detail: `${session.label} - ${describeChannels(session.channels)}` }, 0)
  loadCount++
  ui().resetJob()
  live().setLive({
    deviceId: session.deviceId,
    label: session.label,
    channels: session.channels,
    sampleRate: session.sampleRate,
    processing: session.processing,
  })
  live().setDialogOpen(false)
  ui().announce(
    `Live input started from ${session.label}, ${describeChannels(session.channels)}. The sound is analysed in this browser only. It is not recorded, uploaded or played back.`,
  )
  if (session.processing.length > 0)
    ui().pushToast(
      'info',
      `Your browser kept ${session.processing.join(' and ')} on for this input, so levels and stereo may be changed.`,
    )
  void refreshLiveDevices()
}

/** Stops the live input (or a request still waiting for permission) and releases the device. */
export function stopLive(options: { quiet?: boolean } = {}): void {
  const status = live().status
  capture.close()
  clearLiveTrack()
  if (status !== 'live' && status !== 'requesting') return
  live().setStopped()
  if (!options.quiet) ui().announce('Live input stopped. Nothing was recorded.')
}

/** Latest live input levels for the meters, or null when no live input runs. */
export function liveLevels() {
  return audioEngine.liveLevels()
}

/** Called once from main.tsx. */
export function initApp(): void {
  if (initialized) return
  initialized = true
  audioEngine.setVolume(usePlayerStore.getState().volume)
  audioEngine.on((state) => usePlayerStore.getState().setStatus(state))
  useStemsStore.subscribe((state, prev) => {
    if (state.stems === prev.stems) return
    audioEngine.setMix(Object.fromEntries(state.stems.map((s) => [s.id, { muted: s.muted, solo: s.solo }])))
  })
  void refreshBackendHealth()

  registerProbe('engine', () => audioEngine.debugInfo())
  registerProbe('features', () => {
    const out: Record<string, unknown> = {}
    for (const id of analysisEngine.stemIds) {
      const f = analysisEngine.getFeatures(id)
      if (f) {
        out[id] = {
          level: f.level,
          low: f.low,
          mid: f.mid,
          high: f.high,
          flux: f.flux,
          pulse: f.pulse,
          onsetCount: f.onsetCount,
          pitchHz: f.pitchHz,
          activity: f.activity,
        }
      }
    }
    return { stems: out, global: { ...analysisEngine.global }, ageMs: performance.now() - analysisEngine.updatedAt }
  })
  registerProbe('stores', () => ({
    stems: useStemsStore.getState().stems,
    selectedId: useStemsStore.getState().selectedId,
    settings: { ...useSettingsStore.getState() },
    player: { status: usePlayerStore.getState().status, track: usePlayerStore.getState().track },
    job: useUiStore.getState().job,
    quality: useUiStore.getState().quality,
  }))
  registerProbe('loads', () => loadCount)
  registerProbe('live', () => {
    const s = live()
    return {
      status: s.status,
      message: s.message,
      errorKind: s.errorKind,
      devices: s.devices,
      labelled: s.labelled,
      selectedDeviceId: s.selectedDeviceId,
      active: s.active,
      muted: s.muted,
      dialogOpen: s.dialogOpen,
      trackStates: capture.session ? capture.session.stream.getTracks().map((t) => t.readyState) : [],
      levels: audioEngine.liveLevels(),
    }
  })
  registerProbe('soundstage', () => {
    const layout = analysisEngine.stageLayout
    const round = (v: number) => Math.round(v * 1000) / 1000
    const stems: Record<string, unknown> = {}
    for (const id of analysisEngine.stemIds) {
      const f = analysisEngine.getStage(id)
      if (!f) continue
      stems[id] = {
        channels: f.channels,
        evidence: f.evidence,
        pan: round(f.centerPan),
        width: round(f.overallWidth),
        correlation: round(f.correlation),
        depth: round(f.depth),
        depthConfidence: f.depthConfidence,
        cues: { ...f.cues },
        attackNotes: f.attackNotes,
        decayNotes: f.decayNotes,
        audibleTime: round(f.audibleTime),
        level: round(f.level),
        centerHz: Math.round(f.centerHz),
        lowHz: Math.round(f.lowHz),
        highHz: Math.round(f.highHz),
        phaseWarning: f.phaseWarning,
        energy: Array.from(f.energy, round),
        bandPan: Array.from(f.pan, round),
      }
    }
    return {
      active: analysisEngine.stageActive,
      playing: analysisEngine.stagePlaying,
      ageMs: performance.now() - analysisEngine.stageUpdatedAt,
      costMs: {
        read: round(analysisEngine.stageCost.readMs),
        math: round(analysisEngine.stageCost.mathMs),
        stemsPerFrame: round(analysisEngine.stageCost.stemsPerFrame),
        frames: analysisEngine.stageCost.frames,
      },
      topHz: layout?.topHz ?? 0,
      bandCenters: layout ? Array.from(layout.centerHz, (v) => Math.round(v)) : [],
      stems,
    }
  })

  Object.defineProperty(window, '__MU3D__', {
    configurable: true,
    value: Object.freeze({ read: readProbe, probes: probeNames }),
  })
}
