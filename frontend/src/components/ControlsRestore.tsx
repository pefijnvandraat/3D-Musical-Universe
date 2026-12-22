import { useEffect } from 'react'
import { LIVE_MODE_NAMES, stopLive } from '../app/controller'
import { useLiveStore } from '../state/liveStore'
import { useUiStore } from '../state/uiStore'
import { ControlsIcon, StopIcon } from './icons'

const SHOW = '[data-testid="controls-show"]'
const HIDE = '[data-testid="controls-hide"]'

const focusSoon = (selector: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus())

/**
 * Keeps keyboard focus on a visible control when all controls are hidden or shown.
 * Runs as a store listener, so it sees the focused element before React hides it.
 */
export function useControlsFocus(): void {
  useEffect(
    () =>
      useUiStore.subscribe((s, prev) => {
        if (s.controlsHidden === prev.controlsHidden) return
        const active = document.activeElement
        if (s.controlsHidden) {
          // Only focus inside the hidden controls moves on; the chart, dialogs and the page itself keep it,
          // so Space still plays and pauses after pressing C.
          const lost = active?.closest('#app-controls') && !active.matches('[data-testid="spectrum-canvas"]')
          if (lost) focusSoon(SHOW)
        } else if (active?.closest('[data-testid="controls-restore"]')) {
          focusSoon(HIDE)
        }
      }),
    [],
  )
}

/**
 * Shown while all controls are hidden: one small button to bring them back and,
 * during live input, the live status with its Stop button.
 */
export function ControlsRestore({ live }: { live: boolean }) {
  const toggleControls = useUiStore((s) => s.toggleControls)
  const mode = useLiveStore((s) => s.active?.mode ?? null)
  const muted = useLiveStore((s) => s.muted)

  return (
    <div
      className="pointer-events-none absolute right-3 top-3 z-30 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-end gap-2"
      data-testid="controls-restore"
    >
      {live && (
        <div
          role="group"
          aria-label="Live input"
          className="glass pointer-events-auto flex items-center gap-2 rounded-xl py-1 pl-3 pr-1"
          data-testid="live-mini"
        >
          <span aria-hidden="true" className="relative flex h-2.5 w-2.5">
            <span className={`absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-60 ${muted ? '' : 'motion-safe:animate-ping'}`} />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" />
          </span>
          <span className="text-xs font-bold tracking-[0.2em] text-rose-200">LIVE</span>
          <span className="max-w-[9rem] truncate text-xs text-white/80">{mode ? LIVE_MODE_NAMES[mode] : 'Connecting'}</span>
          <button
            type="button"
            className="btn btn-primary px-2.5 py-1 text-xs"
            aria-label="Stop live input"
            onClick={() => {
              stopLive()
              focusSoon(SHOW)
            }}
            data-testid="live-mini-stop"
          >
            <StopIcon width={12} height={12} /> Stop
          </button>
        </div>
      )}
      <button
        type="button"
        className="btn pointer-events-auto bg-[rgb(15_12_35/0.7)] px-3 py-1.5 text-xs opacity-80 backdrop-blur hover:opacity-100 focus-visible:opacity-100"
        aria-expanded={false}
        onClick={toggleControls}
        title="Show all controls (C)"
        data-testid="controls-show"
      >
        <ControlsIcon /> Show controls
      </button>
    </div>
  )
}
