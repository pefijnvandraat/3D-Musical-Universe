import { useCallback, useEffect, useId, useRef } from 'react'
import { closeLiveDialog, liveUnsupportedReason, startLive, stopLive } from '../app/controller'
import { describeChannels } from '../audio/live/LiveCapture'
import { useLiveStore, type LiveStatus } from '../state/liveStore'
import { CloseIcon, MicIcon, StopIcon } from './icons'

function statusText(status: LiveStatus, label: string | undefined, channels: number | null | undefined): string {
  switch (status) {
    case 'requesting':
      return 'Waiting for the browser. If it asks, choose Allow to use the input.'
    case 'live':
      return `Connected: ${label ?? 'input'}, ${describeChannels(channels ?? null)}.`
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

/**
 * Explains live input before any permission request, lets the user choose
 * the input, and starts or stops it. Uses the native modal <dialog>, which
 * handles focus, Esc and the backdrop.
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
  const ref = useRef<HTMLDialogElement>(null)
  const selectId = useId()
  const hintId = useId()
  const isLive = status === 'live'
  const requesting = status === 'requesting'
  const unsupported = open ? liveUnsupportedReason() : null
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

  const switching = isLive && active !== null && selected !== active.deviceId

  return (
    <dialog
      ref={ref}
      onClose={closeLiveDialog}
      aria-labelledby="live-title"
      className="glass m-auto max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl p-6 text-left text-white/85"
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
        Show a microphone, USB audio interface or mixing desk as it sounds. The Universe and the Soundstage react to the
        input as one whole mix.
      </p>

      <h2 className="mt-4 text-sm font-semibold text-white">Before you start</h2>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-relaxed" data-testid="live-explainer">
        <li>
          Your browser asks for permission when you press <strong>Start live input</strong>. Nothing is requested before
          that.
        </li>
        <li>
          The sound is analysed in this browser only. It is <strong>not recorded, saved or uploaded</strong>, not even to
          the AI separation service.
        </li>
        <li>It is not played through your speakers, so there is no echo or feedback.</li>
        <li>The input is shown as one whole mix. Instruments are not separated live.</li>
        <li>
          Left and right need a stereo input, such as a stereo audio interface or the stereo output of a mixing desk.
          Built-in microphones are usually mono, so everything appears in the middle.
        </li>
        <li>
          The app asks the browser to turn off echo cancellation, noise suppression and automatic gain, so levels and
          stereo stay as they are.
        </li>
      </ul>

      {unsupported ? (
        <p role="alert" className="mt-4 rounded-xl border border-rose-400/40 bg-rose-500/10 p-3 text-sm text-rose-100" data-testid="live-unsupported">
          {unsupported}
        </p>
      ) : (
        <>
          <div className="mt-4">
            <label htmlFor={selectId} className="field-label">
              Input device
            </label>
            <select
              id={selectId}
              ref={focusSelect}
              className="select"
              value={selected}
              aria-describedby={labelled ? undefined : hintId}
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
              <p id={hintId} className="mt-1 text-xs text-white/55">
                Device names appear after you allow access. Until then, use the default input or choose by number.
              </p>
            )}
          </div>

          <p className="mt-3 text-sm text-white/80" data-testid="live-status">
            <span className="font-semibold text-white">Status: </span>
            {statusText(status, active?.label, active?.channels)}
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

          <div className="mt-4 flex flex-wrap gap-2">
            {isLive ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void startLive()}
                  disabled={!switching}
                  data-testid="live-switch"
                >
                  <MicIcon /> Use selected input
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
                  disabled={requesting}
                  data-testid="live-start"
                >
                  <MicIcon /> {requesting ? 'Waiting for permission...' : 'Start live input'}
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
        opened from localhost or over https. Sound from other apps, the system or the network is not captured.
      </p>
    </dialog>
  )
}
