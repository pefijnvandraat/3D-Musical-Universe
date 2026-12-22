import { useEffect } from 'react'
import { seekBy, togglePlay } from '../app/controller'
import { usePlayerStore } from '../state/playerStore'
import { useStemsStore } from '../state/stemsStore'
import { useUiStore, VIEW_ORDER } from '../state/uiStore'

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type
    return type !== 'checkbox' && type !== 'button'
  }
  return false
}

/**
 * Global keyboard shortcuts. Keys are ignored while the user is typing or
 * adjusting a slider, so native control behaviour is never overridden.
 */
export function useKeyboardShortcuts(toggleFullscreen: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
      const ui = useUiStore.getState()
      const stems = useStemsStore.getState()
      const status = usePlayerStore.getState().status
      // A live input is analysed, not played, so it has no play, seek, solo or mute.
      const hasTrack = status !== 'empty' && status !== 'live'
      const inDialog = (e.target as HTMLElement | null)?.closest?.('dialog')
      if (inDialog && e.key !== 'Escape') return
      // Space activates buttons and the summary of a collapsible section; it only plays and pauses elsewhere.
      const onButton = ['BUTTON', 'SUMMARY'].includes((e.target as HTMLElement | null)?.tagName ?? '')

      switch (e.key) {
        case ' ':
          if (onButton || !hasTrack) return
          e.preventDefault()
          void togglePlay()
          break
        case 'ArrowRight':
          if (!hasTrack) return
          e.preventDefault()
          seekBy(5)
          break
        case 'ArrowLeft':
          if (!hasTrack) return
          e.preventDefault()
          seekBy(-5)
          break
        case 'f':
        case 'F':
          toggleFullscreen()
          break
        case 'h':
        case 'H':
        case '?':
          ui.setHelpOpen(!ui.helpOpen)
          break
        case 'r':
        case 'R':
          ui.requestCameraReset()
          break
        case 'v':
        case 'V':
          ui.setViewMode(VIEW_ORDER[(VIEW_ORDER.indexOf(ui.viewMode) + 1) % VIEW_ORDER.length])
          break
        case 'c':
        case 'C':
          ui.toggleControls()
          break
        case 'Escape':
          if (stems.selectedId) stems.select(null)
          break
        case 'm':
        case 'M':
          if (hasTrack && stems.selectedId) stems.toggleMute(stems.selectedId)
          break
        case 's':
        case 'S':
          if (hasTrack && stems.selectedId) stems.toggleSolo(stems.selectedId)
          break
        default:
          if (/^[1-9]$/.test(e.key)) {
            const stem = stems.stems[Number(e.key) - 1]
            if (stem) stems.select(stem.id === stems.selectedId ? null : stem.id)
          }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleFullscreen])
}
