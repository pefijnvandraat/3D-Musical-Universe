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
  cancelStudioFrames,
  describeCaptureError,
  describeChannels,
  listInputs,
  liveSupportProblem,
  openStudioFrames,
  type LiveEnvironment,
  type LiveSession,
} from '../audio/live/LiveCapture'
import { AiRig, MixRig, StudioRig, loadCaptureWorklet, type LiveMode, type LiveRig } from '../audio/live/rigs'
import { BridgeClient, LiveAIClient, fetchBridgeDevices, localServiceProblem } from '../audio/live/services'
import { MAX_STUDIO_PARTS, PROVISIONAL_CHANNELS, mappingProblem, resizeMapping } from '../audio/live/studio'
import { STEM_LABELS, toStemKind, type LoadedStem, type StemDescriptor } from '../audio/types'
import { useLiveStore, type StudioSource } from '../state/liveStore'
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
export const LIVE_MODE_NAMES: Record<LiveMode, string> = { mix: 'Live Mix', ai: 'Live AI', studio: 'Live Studio' }
/** Display order of separated parts. */
const PART_ORDER = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'strings', 'other']
/** Extra wait on top of the service's estimate, so normal variation in separation time does not cut the parts. */
const AI_SAFETY_SECONDS = 0.5
const liveEnvironment: () => LiveEnvironment = browserEnvironment
let watchingDevices = false
let aiClient: LiveAIClient | null = null
let bridgeClient: BridgeClient | null = null
/** Increases with every start and stop, so the late steps of an older start are ignored. */
let liveToken = 0

const capture = new LiveCapture(() => liveEnvironment(), {
  onEnded: (session) => {
    liveToken++
    closeServices()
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

/** Why browser live input cannot work in this browser, or null when it can. */
export function liveUnsupportedReason(): string | null {
  return liveSupportProblem(liveEnvironment())?.message ?? null
}

const SERVICE_DOWN = 'The local service is not running. Start it with start.ps1 (see the README).'
const SERVICE_OLD = 'This version of the local service does not have this feature. Update it and restart it.'

/** Why Live AI cannot start, or null when it can. Nothing here asks for the microphone. */
export function liveAiProblem(health: HealthDto | null = ui().health): string | null {
  const browser = liveUnsupportedReason() ?? localServiceProblem()
  if (browser) return browser
  if (typeof AudioWorkletNode === 'undefined') return 'This browser cannot run the audio worklet that Live AI needs. Use Live Mix or Live Studio.'
  if (!health) return SERVICE_DOWN
  if (!health.live_ai) return SERVICE_OLD
  if (!health.live_ai.available) return health.live_ai.reason ?? 'The AI model is not available.'
  return health.live_ai.model === 'umxhq' ? null : 'Restart the updated local service to use Open-Unmix HQ for Live AI.'
}

/** Why the chosen Studio source cannot start, or null when it can. */
export function studioSourceProblem(source: StudioSource, health: HealthDto | null = ui().health): string | null {
  if (source === 'browser') return liveUnsupportedReason()
  const problem = localServiceProblem()
  if (problem) return problem
  if (!health) return SERVICE_DOWN
  if (!health.bridge) return SERVICE_OLD
  return health.bridge.available ? null : (health.bridge.reason ?? 'The local audio bridge is not available.')
}

/** The dialog shows live-input problems itself; when it is closed they appear as a message. */
function reportLiveProblem(message: string): void {
  if (live().dialogOpen) return
  ui().pushToast('error', message)
  ui().announce(message)
}

function closeServices(): void {
  const ai = aiClient
  const bridge = bridgeClient
  aiClient = null
  bridgeClient = null
  ai?.stop()
  bridge?.stop()
}

function clearLiveTrack(): void {
  if (!audioEngine.isLive) return
  audioEngine.unload()
  analysisEngine.detach()
  useStemsStore.getState().setStems([])
  usePlayerStore.getState().setTrack(null, 0)
}

function byPartOrder(descs: StemDescriptor[]): StemDescriptor[] {
  const rank = (d: StemDescriptor) => {
    const i = PART_ORDER.indexOf(d.kind)
    return i < 0 ? PART_ORDER.length : i
  }
  return [...descs].sort((a, b) => rank(a) - rank(b))
}

/** Makes a live graph the current "track": analysis, instrument list and transport follow it. */
function installLive(rig: LiveRig, descs: StemDescriptor[], detail: string): void {
  activeLoad?.abort()
  activeLoad = null
  audioEngine.loadLiveRig(rig)
  analysisEngine.attach(audioEngine.analysers, audioEngine.context.sampleRate)
  useStemsStore.getState().setStems(descs.map((d) => ({ ...d })))
  usePlayerStore.getState().setTrack({ title: 'Live input', source: 'live', detail }, 0)
  loadCount++
  ui().resetJob()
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

/** Asks the local audio bridge which inputs it can open. This does not open any input. */
export async function refreshBridgeDevices(): Promise<void> {
  live().setBridgeList('loading')
  try {
    const devices = await fetchBridgeDevices()
    live().setBridgeList(
      'ready',
      devices,
      devices.length > 0 ? null : 'The audio bridge found no inputs. Connect an audio interface and press Refresh.',
    )
  } catch (err) {
    live().setBridgeList('error', [], err instanceof Error ? err.message : 'The audio bridge could not list its inputs.')
  }
}

export function openLiveDialog(): void {
  live().setDialogOpen(true)
  watchDevices()
  void refreshLiveDevices()
  void refreshBackendHealth().then(() => {
    const s = live()
    if (s.mode === 'studio' && s.studioSource === 'bridge' && s.bridgeList !== 'loading') void refreshBridgeDevices()
  })
}

export function closeLiveDialog(): void {
  live().setDialogOpen(false)
}

export function setLiveMode(mode: LiveMode): void {
  live().setMode(mode)
}

export function setStudioSource(source: StudioSource): void {
  live().setStudioSource(source)
  if (source === 'bridge') void refreshBridgeDevices()
}

/**
 * Starts the live input in the chosen mode, or switches to the selected input
 * while one is running. Call it from the Start click: the audio context
 * resumes inside the click, and the browser asks for permission only now.
 */
export async function startLive(): Promise<void> {
  const s = live()
  if (s.mode === 'studio' && s.studioSource === 'bridge') return startBridge()
  const mode = s.mode
  const problem = liveSupportProblem(liveEnvironment())
  if (problem) {
    live().setError(problem.kind, problem.message)
    reportLiveProblem(problem.message)
    return
  }
  if (mode === 'studio') {
    const mappingIssue = mappingProblem(s.assignments, s.browserChannels ?? PROVISIONAL_CHANNELS)
    if (mappingIssue) {
      live().setError('mapping', mappingIssue)
      reportLiveProblem(mappingIssue)
      return
    }
  }
  const deviceId = s.selectedDeviceId
  const ctx = audioEngine.context
  const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume().catch(() => undefined)
  watchDevices()
  closeServices()
  capture.close()
  clearLiveTrack()
  const token = ++liveToken
  live().setRequesting()
  if (mode === 'ai') {
    // Checked before asking for the microphone, so a missing model never causes a needless permission prompt.
    const reason = liveAiProblem(await refreshBackendHealth())
    if (token !== liveToken) return
    if (reason) {
      clearLiveTrack()
      live().setError('service', reason)
      reportLiveProblem(reason)
      return
    }
  }
  let session: LiveSession | null
  try {
    session = await capture.open(deviceId, mode === 'studio')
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
  if (capture.session !== session || token !== liveToken) return
  if (mode === 'ai') {
    try {
      await loadCaptureWorklet(ctx)
    } catch {
      if (capture.session !== session || token !== liveToken) return
      capture.close()
      clearLiveTrack()
      const message = 'This browser could not start the audio worklet that Live AI needs. Use Live Mix or Live Studio.'
      live().setError('unsupported', message)
      reportLiveProblem(message)
      return
    }
  }
  if (capture.session !== session || token !== liveToken) return
  let channelText = describeChannels(session.channels)
  if (mode === 'studio') {
    const failed = (error: unknown) => {
      if (token !== liveToken || capture.session !== session) return
      capture.close()
      clearLiveTrack()
      const reason = error instanceof Error ? error.message : 'Could not read the input channels.'
      const message = `Live Studio stopped. ${reason} Try the local audio bridge.`
      live().setError('unknown', message)
      reportLiveProblem(message)
    }
    let frames: Awaited<ReturnType<typeof openStudioFrames>> = null
    try {
      frames = await openStudioFrames(session)
      if (capture.session !== session || token !== liveToken) {
        if (frames) cancelStudioFrames(frames.reader)
        return
      }
      const width = frames?.channels ?? session.channels
      session.channels = width === null ? null : Math.min(width, MAX_STUDIO_PARTS)
      const count = session.channels ?? 1
      channelText = describeChannels(session.channels, true)
      const previous = s.browserChannels ?? PROVISIONAL_CHANNELS
      const mapping = resizeMapping(s.assignments, previous, count)
      const rig = new StudioRig(ctx, { kind: 'browser', stream: session.stream, channels: session.channels, frames: frames?.reader }, mapping)
      installLive(rig, rig.parts.map((p) => p.desc), `${LIVE_MODE_NAMES.studio} - ${session.label} - ${channelText}`)
      live().setAssignments(mapping)
      live().setAppliedAssignments(mapping.map((a) => ({ ...a })))
      if (!frames && count > 2)
        ui().pushToast('info', `The browser reports ${count} channels but may mix them together. Check each input separately or use the local audio bridge.`)
      else if (width === null || count !== previous || width > count)
        ui().pushToast('info', `Live Studio: ${channelText}. Check the mapping and meters in Input settings. Try the bridge for missing inputs.`)
      void rig.readFrames().catch(failed)
    } catch (error) {
      failed(error)
      if (frames) cancelStudioFrames(frames.reader)
      return
    }
  } else {
    installLive(new MixRig(ctx, session.stream, session.channels, LIVE_STEM), [LIVE_STEM], `${LIVE_MODE_NAMES[mode]} - ${session.label} - ${channelText}`)
  }
  live().setLive({
    mode,
    studioSource: mode === 'studio' ? 'browser' : null,
    deviceId: session.deviceId,
    label: session.label,
    channels: session.channels,
    sampleRate: session.sampleRate,
    processing: session.processing,
  })
  live().setDialogOpen(false)
  const privacy = 'The sound is analysed on this computer only. It is not recorded, uploaded or played back.'
  if (mode === 'ai') {
    ui().announce(`Live input started from ${session.label}. Live AI is starting; until it is ready the input is shown as one mix. ${privacy}`)
    startAi(session, token)
  } else if (mode === 'studio') {
    ui().announce(`Live Studio started from ${session.label}, ${channelText}, as ${live().appliedAssignments?.length ?? 0} instruments. ${privacy}`)
  } else {
    ui().announce(`Live input started from ${session.label}, ${channelText}. ${privacy}`)
  }
  if (session.processing.length > 0)
    ui().pushToast(
      'info',
      `Your browser kept ${session.processing.join(' and ')} on for this input, so levels and stereo may be changed.`,
    )
  void refreshLiveDevices()
}

/** Connects the running input to the local AI service; the input is shown as one mix until the parts arrive. */
function startAi(session: LiveSession, token: number): void {
  const ctx = audioEngine.context
  live().setAi({
    phase: 'connecting',
    message: 'Connecting to the AI service on this computer',
    ready: null,
    delaySeconds: null,
    skippedSeconds: 0,
    droppedChunks: 0,
    lateChunks: 0,
    forwardSeconds: null,
    unsentBlocks: 0,
  })
  let rig: AiRig | null = null
  const current = () => aiClient === client && token === liveToken && capture.session === session
  const client: LiveAIClient = new LiveAIClient({
    status: (message) => {
      if (current()) live().patchAi({ phase: 'preparing', message })
    },
    ready: (info) => {
      if (!current()) return
      const descs = info.sources.map((name) => {
        const kind = toStemKind(name)
        return { id: name, kind, label: STEM_LABELS[kind] }
      })
      rig = new AiRig(ctx, session.stream, session.channels, descs.map((desc) => ({ id: desc.id, desc })), info.delaySeconds + AI_SAFETY_SECONDS)
      installLive(rig, byPartOrder(descs), `${LIVE_MODE_NAMES.ai} - ${session.label} - separated by ${info.modelLabel}`)
      const sink = rig
      sink.stream((start, left, right) => {
        client.sendBlock(start, left, right)
      })
      live().patchAi({ phase: 'running', message: 'Separating', ready: info, delaySeconds: sink.delaySeconds, forwardSeconds: info.forwardSeconds })
      ui().announce(
        `Live AI is running on ${info.deviceName || info.device}. The separated parts appear about ${Math.round(sink.delaySeconds)} seconds after the sound.`,
      )
    },
    chunk: (chunk) => {
      if (!rig || !current()) return
      rig.pushChunk(chunk, client.ready?.sampleRate ?? 44100)
      live().patchAi({ delaySeconds: rig.delaySeconds, lateChunks: rig.scheduler.lateBlocks, unsentBlocks: client.unsentBlocks + rig.skippedBlocks })
    },
    stats: (stats) => {
      if (current()) live().patchAi({ skippedSeconds: stats.skippedSeconds, droppedChunks: stats.droppedChunks, forwardSeconds: stats.forwardSeconds })
    },
    failed: (message) => {
      if (!current()) return
      aiClient = null
      fallBackToMix(session, message)
    },
  })
  aiClient = client
  client.start(ctx.sampleRate)
}

/** Live AI stopped: keep the same input running as Live Mix, without asking for permission again. */
function fallBackToMix(session: LiveSession, message: string): void {
  live().setAi(null)
  const active = live().active
  if (capture.session !== session || !active) return
  installLive(
    new MixRig(audioEngine.context, session.stream, session.channels, LIVE_STEM),
    [LIVE_STEM],
    `${LIVE_MODE_NAMES.mix} - ${session.label} - ${describeChannels(session.channels)}`,
  )
  live().setLive({ ...active, mode: 'mix' })
  const text = `Live AI stopped. ${message} The input is now shown as Live Mix.`
  ui().pushToast('error', text)
  ui().announce(text)
}

/** Live Studio through the local audio bridge: every channel of an audio interface, read by the local service. */
async function startBridge(): Promise<void> {
  const s = live()
  const sourceIssue = studioSourceProblem('bridge')
  const device = s.bridgeDevices.find((d) => d.id === s.bridgeDeviceId)
  const issue =
    sourceIssue ??
    (device ? mappingProblem(s.assignments, device.channels) : 'Choose an input of the audio bridge first. Press Refresh if the list is empty.')
  if (issue || !device) {
    const message = issue ?? 'Choose an input of the audio bridge first.'
    live().setError(sourceIssue ? 'service' : 'mapping', message)
    reportLiveProblem(message)
    return
  }
  const ctx = audioEngine.context
  const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume().catch(() => undefined)
  closeServices()
  capture.close()
  clearLiveTrack()
  const token = ++liveToken
  live().setRequesting()
  const mapping = s.assignments.map((a) => ({ ...a }))
  await resumed
  if (token !== liveToken) return
  let rig: StudioRig | null = null
  const client: BridgeClient = new BridgeClient({
    ready: (info) => {
      if (bridgeClient !== client) return
      rig = new StudioRig(ctx, { kind: 'bridge', channels: info.channels, sampleRate: info.sampleRate }, mapping)
      installLive(
        rig,
        rig.parts.map((p) => p.desc),
        `${LIVE_MODE_NAMES.studio} - ${info.device.name} - ${info.channels} channels through the local audio bridge`,
      )
      live().setAppliedAssignments(mapping)
      live().setLive({
        mode: 'studio',
        studioSource: 'bridge',
        deviceId: info.device.id,
        label: info.device.name,
        channels: info.channels,
        sampleRate: info.deviceSampleRate,
        processing: [],
      })
      live().setDialogOpen(false)
      ui().announce(
        `Live Studio started from ${info.device.name} through the local audio bridge: ${info.channels} channels as ${mapping.length} instruments. Nothing is recorded or played back.`,
      )
    },
    block: (block) => rig?.pushBlock(block.channels, client.ready?.sampleRate ?? ctx.sampleRate),
    stats: () => undefined,
    failed: (message) => {
      if (bridgeClient !== client) return
      bridgeClient = null
      const wasLive = rig !== null
      clearLiveTrack()
      if (wasLive) live().setDisconnected(message)
      else live().setError('service', message)
      reportLiveProblem(message)
      void refreshBridgeDevices()
    },
  })
  bridgeClient = client
  client.start(device.id, device.channels, ctx.sampleRate)
}

/**
 * Applies the edited channel mapping to the running Live Studio input without
 * restarting it. Returns a problem to show, or null when it was applied.
 */
export function applyStudioMapping(): string | null {
  const rig = audioEngine.liveRig
  if (!(rig instanceof StudioRig)) return 'Live Studio is not running.'
  const { assignments, studioSource, active, selectedDeviceId, bridgeDeviceId } = live()
  if (active?.studioSource !== studioSource || active.deviceId !== (studioSource === 'bridge' ? bridgeDeviceId : selectedDeviceId))
    return 'Switch to the selected input before applying this mapping.'
  const problem = mappingProblem(assignments, rig.channelCount)
  if (problem) return problem
  rig.remap(assignments)
  analysisEngine.attach(audioEngine.analysers, audioEngine.context.sampleRate)
  useStemsStore.getState().setStems(rig.parts.map((p) => ({ ...p.desc })))
  live().setAppliedAssignments(assignments.map((a) => ({ ...a })))
  ui().announce(`Channel mapping applied: ${assignments.length} instrument${assignments.length === 1 ? '' : 's'}.`)
  return null
}

/** Stops the live input (or a start still waiting for permission or the service) and releases the device. */
export function stopLive(options: { quiet?: boolean } = {}): void {
  const status = live().status
  liveToken++
  closeServices()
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

/** Level per input channel for the Studio meters, or null. */
export function liveChannelLevels() {
  return audioEngine.channelLevels()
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
      mode: s.mode,
      studioSource: s.studioSource,
      assignments: s.assignments,
      appliedAssignments: s.appliedAssignments,
      bridge: { list: s.bridgeList, devices: s.bridgeDevices, deviceId: s.bridgeDeviceId, message: s.bridgeMessage },
      ai: s.ai,
      services: { ai: aiClient !== null, bridge: bridgeClient !== null, aiSent: aiClient?.sentBlocks ?? 0 },
      trackStates: capture.session ? capture.session.stream.getTracks().map((t) => t.readyState) : [],
      levels: audioEngine.liveLevels(),
      channelLevels: audioEngine.channelLevels(),
      partLevels: audioEngine.partLevels(),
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
