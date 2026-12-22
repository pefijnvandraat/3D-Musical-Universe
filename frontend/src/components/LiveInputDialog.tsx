import { useCallback, useEffect, useId, useRef } from 'react'
import {
  LIVE_MODE_NAMES,
  closeLiveDialog,
  liveAiProblem,
  liveUnsupportedReason,
  refreshBridgeDevices,
  setLiveMode,
  setStudioSource,
  startLive,
  stopLive,
  studioSourceProblem,
} from '../app/controller'
import { describeChannels } from '../audio/live/LiveCapture'
import type { LiveMode } from '../audio/live/rigs'
import { mappingProblem } from '../audio/live/studio'
import { useLiveStore, type ActiveInput, type LiveStatus, type StudioSource } from '../state/liveStore'
import { useUiStore } from '../state/uiStore'
import { CloseIcon, MicIcon, StopIcon } from './icons'
import { StudioMappingEditor } from './StudioMappingEditor'

function statusText(status: LiveStatus, active: ActiveInput | null, waitingFor: 'browser' | 'bridge'): string {
  switch (status) {
    case 'requesting':
      return waitingFor === 'bridge'
        ? 'Waiting for the local audio bridge to open the input.'
        : 'Waiting for the browser. If it asks, choose Allow to use the input.'
    case 'live':
      return `Connected: ${active?.label ?? 'input'}, ${describeChannels(active?.channels ?? null)}${active ? ` (${LIVE_MODE_NAMES[active.mode]})` : ''}.`
    case 'stopped':
      return 'Stopped. The input is released.'
    case 'disconnected':
      return 'Disconnected.'
    case 'error':
      return 'Not started.'
    default:
      return 'Not started. Nothing is requested until you press Start.'
  }
}

/** Sets the real `autofocus` attribute, which showModal() uses; React's autoFocus prop does not render it. */
function useAutofocus(active: boolean) {
  return useCallback(
    (el: HTMLElement | null) => {
      el?.toggleAttribute('autofocus', active)
    },
    [active],
  )
}

const MODE_TEXT: Record<LiveMode, string> = {
  mix: 'The whole input as one mix. Works with any input and needs no local service.',
  ai: 'The AI on this computer splits a stereo music input into vocals, drums, bass and other. The parts appear several seconds after the sound.',
  studio: 'Each channel of an audio interface or DAW is shown as the instrument you choose. Nothing is guessed from the sound.',
}

const SOURCE_TEXT: Record<StudioSource, string> = {
  browser: 'The input the browser offers. Browsers give at most 2 channels.',
  bridge: 'The local service reads every channel of an audio interface on this computer. Needs the sounddevice package.',
}

/**
 * Explains live input before any permission request, lets the user choose the
 * mode, the input and (for Live Studio) which channel is which instrument, and
 * starts or stops it. Uses the native modal <dialog>, which handles focus, Esc
 * and the backdrop. Nothing starts until the user presses Start.
 */
export function LiveInputDialog() {
  const open = useLiveStore((s) => s.dialogOpen)
  const status = useLiveStore((s) => s.status)
  const message = useLiveStore((s) => s.message)
  const devices = useLiveStore((s) => s.devices)
  const labelled = useLiveStore((s) => s.labelled)
  const selected = useLiveStore((s) => s.selectedDeviceId)
  const selectDevice = useLiveStore((s) => s.selectDevice)
  const active = useLiveStore((s) => s.active)
  const mode = useLiveStore((s) => s.mode)
  const studioSource = useLiveStore((s) => s.studioSource)
  const assignments = useLiveStore((s) => s.assignments)
  const bridgeDevices = useLiveStore((s) => s.bridgeDevices)
  const bridgeDeviceId = useLiveStore((s) => s.bridgeDeviceId)
  const bridgeList = useLiveStore((s) => s.bridgeList)
  const bridgeMessage = useLiveStore((s) => s.bridgeMessage)
  const selectBridgeDevice = useLiveStore((s) => s.selectBridgeDevice)
  const health = useUiStore((s) => s.health)
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const isLive = status === 'live'
  const requesting = status === 'requesting'
  const bridge = mode === 'studio' && studioSource === 'bridge'
  const unsupported = open && !bridge ? liveUnsupportedReason() : null
  const bridgeDevice = bridgeDevices.find((d) => d.id === bridgeDeviceId) ?? null

  const aiProblem = open && mode === 'ai' ? liveAiProblem(health) : null
  const sourceProblem = open && mode === 'studio' ? studioSourceProblem(studioSource, health) : null
  const studioChannels = bridge
    ? (bridgeDevice?.channels ?? 0)
    : active?.mode === 'studio' && active.studioSource === 'browser'
      ? Math.max(1, Math.min(active.channels ?? 2, 2))
      : 2
  const runningStudio = isLive && active?.mode === 'studio' && active.studioSource === studioSource && (!bridge || active.deviceId === bridgeDeviceId)
  let startProblem: string | null = mode === 'ai' ? aiProblem : mode === 'studio' ? sourceProblem : null
  if (!startProblem && bridge && !bridgeDevice)
    startProblem =
      bridgeList === 'loading' ? 'Looking for inputs...' : 'Choose an input of the audio bridge first. Press Refresh if the list is empty.'
  if (!startProblem && mode === 'studio' && !runningStudio) startProblem = mappingProblem(assignments, studioChannels)

  const focusSelect = useAutofocus(isLive)
  const focusStart = useAutofocus(!isLive)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
      // The button that opened the dialog may be gone (the welcome panel hides once live input starts),
      // which can leave focus on the page or on a hidden control inside the closed dialog.
      requestAnimationFrame(() => {
        const focused = document.activeElement
        if (!focused || focused === document.body || dialog.contains(focused))
          document.querySelector<HTMLElement>('[data-live-focus]')?.focus()
      })
    }
  }, [open])

  const settingsChanged =
    isLive &&
    active !== null &&
    (active.mode !== mode ||
      (mode === 'studio' && active.studioSource !== studioSource) ||
      (bridge ? bridgeDeviceId !== active.deviceId : selected !== active.deviceId))
  const switchLabel = active && active.mode !== mode ? `Switch to ${LIVE_MODE_NAMES[mode]}` : 'Use selected input'
  const startLabel = requesting ? (bridge ? 'Opening the input...' : 'Waiting for permission...') : `Start ${LIVE_MODE_NAMES[mode]}`
  const problemId = `${id}-problem`

  return (
    <dialog
      ref={ref}
      onClose={closeLiveDialog}
      aria-labelledby="live-title"
      className="glass m-auto max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6 text-left text-white/85"
      data-testid="live-dialog"
    >
      <div className="flex items-start justify-between gap-3">
        <h1 id="live-title" className="flex items-center gap-2 text-xl font-semibold text-white">
          <MicIcon width={20} height={20} /> Live input
        </h1>
        <button type="button" className="icon-btn" onClick={closeLiveDialog} aria-label="Close live input">
          <CloseIcon />
        </button>
      </div>
      <p className="mt-2 text-sm leading-relaxed">
        Show a microphone, USB audio interface, mixing desk or DAW output as it sounds, in the Universe, the Soundstage and
        the Spectrum.
      </p>

      <fieldset className="mt-4" data-testid="live-mode">
        <legend className="text-sm font-semibold text-white">How to show the input</legend>
        <div className="mt-1 grid gap-2 sm:grid-cols-3">
          {(['mix', 'ai', 'studio'] as const).map((m) => {
            const reason = m === 'ai' && open ? liveAiProblem(health) : null
            return (
              <label
                key={m}
                className={`flex cursor-pointer flex-col gap-1 rounded-xl border p-2.5 text-xs leading-snug ${
                  mode === m ? 'border-cyan-300/70 bg-cyan-400/10' : 'border-white/10 hover:border-white/25'
                }`}
              >
                <span className="flex items-center gap-2 text-sm font-semibold text-white">
                  <input
                    type="radio"
                    name={`${id}-mode`}
                    value={m}
                    checked={mode === m}
                    onChange={() => setLiveMode(m)}
                    disabled={requesting}
                    aria-describedby={`${id}-mode-${m}`}
                    data-testid={`live-mode-${m}`}
                  />
                  {LIVE_MODE_NAMES[m]}
                </span>
                <span id={`${id}-mode-${m}`} className="text-white/70">
                  {MODE_TEXT[m]}
                  {reason && <span className="mt-1 block text-amber-100/90">Not available now: {reason}</span>}
                </span>
              </label>
            )
          })}
        </div>
      </fieldset>

      <h2 className="mt-4 text-sm font-semibold text-white">Before you start</h2>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-relaxed" data-testid="live-explainer">
        {bridge ? (
          <li>
            The local audio bridge opens the interface only when you press <strong>Start</strong>, and closes it when you
            press Stop. The browser does not ask, because the service on this computer reads the interface.
          </li>
        ) : (
          <li>
            Your browser asks for permission when you press <strong>Start</strong>. Nothing is requested before that.
          </li>
        )}
        <li>
          The sound is analysed on this computer only. It is <strong>not recorded, saved or uploaded</strong>.
          {mode === 'ai' &&
            ' Live AI sends it to the AI service on this computer (address 127.0.0.1), which keeps only the last few seconds while it works.'}
          {bridge && ' The bridge sends the channels from the service on this computer to this page.'}
        </li>
        <li>It is not played through your speakers, so there is no echo or feedback.</li>
        {mode === 'mix' && <li>The input is shown as one whole mix. Instruments are not separated.</li>}
        {mode === 'ai' && (
          <li>
            Separation is heavy work. On the test computer without a graphics card the parts arrived 8 to 14 seconds after
            the sound. Without a graphics card the browser also draws the 3D scene on the processor; when that leaves too
            little time, Live AI says so and the input continues as Live Mix. A computer that falls behind later skips parts
            of the input and the app shows how much.
          </li>
        )}
        {mode === 'studio' && (
          <li>
            The app does not guess instruments. You say which channel carries which instrument, for example from the direct
            outputs of a mixing desk or a DAW.
          </li>
        )}
        {!bridge && (
          <li>
            Left and right need a stereo input. Built-in microphones are usually mono, so everything appears in the
            middle. The app asks the browser to turn off echo cancellation, noise suppression and automatic gain.
          </li>
        )}
      </ul>

      {mode === 'ai' && (
        <p className="mt-3 rounded-xl border border-white/10 p-3 text-xs leading-relaxed text-white/70" data-testid="live-ai-info">
          Model: {health?.live_ai?.model_label ?? 'Demucs'}. The Demucs code is MIT licensed. Its model weights are
          downloaded by Demucs the first time you use it and come with their own terms; see the README before using them
          commercially. If Live AI stops, the input keeps running as Live Mix.
        </p>
      )}

      {mode === 'studio' && (
        <fieldset className="mt-4" data-testid="studio-source">
          <legend className="text-sm font-semibold text-white">Where the channels come from</legend>
          <div className="mt-1 grid gap-2 sm:grid-cols-2">
            {(['browser', 'bridge'] as const).map((src) => {
              const reason = open ? studioSourceProblem(src, health) : null
              return (
                <label
                  key={src}
                  className={`flex cursor-pointer flex-col gap-1 rounded-xl border p-2.5 text-xs leading-snug ${
                    studioSource === src ? 'border-cyan-300/70 bg-cyan-400/10' : 'border-white/10 hover:border-white/25'
                  }`}
                >
                  <span className="flex items-center gap-2 text-sm font-semibold text-white">
                    <input
                      type="radio"
                      name={`${id}-source`}
                      value={src}
                      checked={studioSource === src}
                      onChange={() => setStudioSource(src)}
                      disabled={requesting}
                      aria-describedby={`${id}-source-${src}`}
                      data-testid={`studio-source-${src}`}
                    />
                    {src === 'browser' ? 'Browser input' : 'Local audio bridge'}
                  </span>
                  <span id={`${id}-source-${src}`} className="text-white/70">
                    {SOURCE_TEXT[src]}
                    {reason && <span className="mt-1 block text-amber-100/90">Not available now: {reason}</span>}
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>
      )}

      {unsupported ? (
        <p role="alert" className="mt-4 rounded-xl border border-rose-400/40 bg-rose-500/10 p-3 text-sm text-rose-100" data-testid="live-unsupported">
          {unsupported}
        </p>
      ) : (
        <>
          {bridge ? (
            <div className="mt-4">
              <label htmlFor={`${id}-bridge`} className="field-label">
                Audio bridge input
              </label>
              <div className="flex gap-2">
                <select
                  id={`${id}-bridge`}
                  ref={focusSelect}
                  className="select"
                  value={bridgeDeviceId}
                  onChange={(e) => selectBridgeDevice(e.target.value)}
                  disabled={requesting || bridgeDevices.length === 0}
                  data-testid="live-bridge-device"
                >
                  {bridgeDevices.length === 0 && <option value="">No inputs found</option>}
                  {bridgeDevices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} - {d.channels} channel{d.channels === 1 ? '' : 's'}
                      {d.hostApi ? `, ${d.hostApi}` : ''}
                      {d.simulated ? ' (simulated)' : ''}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn shrink-0"
                  onClick={() => void refreshBridgeDevices()}
                  disabled={requesting || bridgeList === 'loading'}
                  data-testid="live-bridge-refresh"
                >
                  {bridgeList === 'loading' ? 'Looking...' : 'Refresh'}
                </button>
              </div>
              {bridgeMessage && (
                <p className="mt-1 text-xs text-amber-100/85" data-testid="live-bridge-message">
                  {bridgeMessage}
                </p>
              )}
            </div>
          ) : (
            <div className="mt-4">
              <label htmlFor={`${id}-device`} className="field-label">
                Input device
              </label>
              <select
                id={`${id}-device`}
                ref={focusSelect}
                className="select"
                value={selected}
                aria-describedby={labelled ? undefined : `${id}-hint`}
                onChange={(e) => selectDevice(e.target.value)}
                disabled={requesting}
                data-testid="live-device"
              >
                <option value="">Default input (chosen by your browser or system)</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
              {!labelled && (
                <p id={`${id}-hint`} className="mt-1 text-xs text-white/55">
                  Device names appear after you allow access. Until then, use the default input or choose by number.
                </p>
              )}
            </div>
          )}

          {mode === 'studio' && (bridge ? bridgeDevice !== null : true) && (
            <StudioMappingEditor
              channels={studioChannels}
              channelNames={bridge ? (bridgeDevice?.channelNames ?? null) : null}
              running={runningStudio}
            />
          )}

          <p className="mt-3 text-sm text-white/80" data-testid="live-status">
            <span className="font-semibold text-white">Status: </span>
            {statusText(status, active, bridge ? 'bridge' : 'browser')}
          </p>
          {(status === 'error' || status === 'disconnected') && message && (
            <p role="alert" className="mt-2 rounded-xl border border-rose-400/40 bg-rose-500/10 p-3 text-sm text-rose-100" data-testid="live-error">
              {message}
            </p>
          )}
          {isLive && active?.channels === 1 && (
            <p className="mt-2 text-xs text-amber-100/85" data-testid="live-mono-note">
              This input is mono, so the Soundstage shows everything in the middle. Use a stereo input to see left and right.
            </p>
          )}
          {isLive && active && active.processing.length > 0 && (
            <p className="mt-2 text-xs text-amber-100/85">
              Your browser kept {active.processing.join(' and ')} on, so levels and stereo may be changed.
            </p>
          )}
          {startProblem && !requesting && (
            <p id={problemId} className="mt-2 text-xs text-amber-100" data-testid="live-start-problem">
              {startProblem}
            </p>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {isLive ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void startLive()}
                  disabled={!settingsChanged || startProblem !== null}
                  aria-describedby={startProblem ? problemId : undefined}
                  data-testid="live-switch"
                >
                  <MicIcon /> {switchLabel}
                </button>
                <button type="button" className="btn" onClick={() => stopLive()} data-testid="live-dialog-stop">
                  <StopIcon /> Stop live input
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  ref={focusStart}
                  className="btn btn-primary"
                  onClick={() => void startLive()}
                  disabled={requesting || startProblem !== null}
                  aria-describedby={startProblem ? problemId : undefined}
                  data-testid="live-start"
                >
                  <MicIcon /> {startLabel}
                </button>
                {requesting && (
                  <button type="button" className="btn" onClick={() => stopLive()}>
                    Cancel
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
      <p className="mt-4 text-xs text-white/50">
        Tested in Chrome-based browsers. Firefox and Safari also support live input but were not tested. The page must be
        opened from localhost or over https. Sound from other apps, the system or the network is not captured. The audio
        bridge was tested with simulated devices and a stereo Windows input; no multichannel interface was available for
        testing.
      </p>
    </dialog>
  )
}
