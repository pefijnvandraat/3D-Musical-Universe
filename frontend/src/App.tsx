import { DropZone } from './components/DropZone'
import { HelpDialog } from './components/HelpDialog'
import { InstrumentCard } from './components/InstrumentCard'
import { Notifications, PerfStats } from './components/Notifications'
import { ProcessingOverlay } from './components/ProcessingOverlay'
import { SettingsPanel } from './components/SettingsPanel'
import { StemPanel } from './components/StemPanel'
import { TopBar } from './components/TopBar'
import { TransportBar } from './components/TransportBar'
import { WelcomePanel } from './components/WelcomePanel'
import { PanelIcon } from './components/icons'
import { useFullscreen } from './hooks/useFullscreen'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { UniverseCanvas } from './scenes/UniverseCanvas'
import { usePlayerStore } from './state/playerStore'
import { useUiStore } from './state/uiStore'

export default function App() {
  const fullscreen = useFullscreen()
  useKeyboardShortcuts(fullscreen.toggle)
  const hasTrack = usePlayerStore((s) => s.status !== 'empty')
  const jobIdle = useUiStore((s) => s.job.phase === 'idle' || s.job.phase === 'cancelled')
  const leftOpen = useUiStore((s) => s.leftPanelOpen)
  const rightOpen = useUiStore((s) => s.rightPanelOpen)
  const togglePanel = useUiStore((s) => s.togglePanel)

  return (
    <div className="relative h-full w-full overflow-hidden">
      <main className="absolute inset-0 z-0" aria-label="3D music universe">
        <p className="sr-only">
          An interactive 3D scene. Each instrument of the loaded song is shown as its own animated shape around a central
          star. Use the Instruments panel to select, solo, mute or hide instruments with the keyboard.
        </p>
        <UniverseCanvas />
      </main>

      <div className="pointer-events-none absolute inset-0 z-10 flex flex-col gap-3 p-3">
        <TopBar />
        <div className="flex min-h-0 flex-1 items-start justify-between gap-3">
          <div className="flex h-full min-h-0 flex-col gap-2">
            <button
              type="button"
              className="icon-btn glass pointer-events-auto"
              aria-expanded={leftOpen}
              aria-controls="left-panel"
              aria-label={leftOpen ? 'Hide instruments panel' : 'Show instruments panel'}
              onClick={() => togglePanel('left')}
            >
              <PanelIcon />
            </button>
            <div id="left-panel" className="flex min-h-0 flex-col gap-2" hidden={!leftOpen}>
              <StemPanel />
              <InstrumentCard />
            </div>
          </div>
          <div className="flex max-h-full min-h-0 flex-col items-end gap-2">
            <button
              type="button"
              className="icon-btn glass pointer-events-auto"
              aria-expanded={rightOpen}
              aria-controls="right-panel"
              aria-label={rightOpen ? 'Hide visualization settings' : 'Show visualization settings'}
              onClick={() => togglePanel('right')}
            >
              <PanelIcon className="scale-x-[-1]" />
            </button>
            <div id="right-panel" className="flex min-h-0" hidden={!rightOpen}>
              <SettingsPanel />
            </div>
          </div>
        </div>
        <TransportBar />
      </div>

      {!hasTrack && jobIdle && <WelcomePanel />}
      <ProcessingOverlay />
      <PerfStats />
      <Notifications />
      <DropZone />
      <HelpDialog />
    </div>
  )
}
