import { DropZone } from './components/DropZone'
import { ControlsRestore, useControlsFocus } from './components/ControlsRestore'
import { HelpDialog } from './components/HelpDialog'
import { InstrumentCard } from './components/InstrumentCard'
import { LiveInputDialog } from './components/LiveInputDialog'
import { LiveTransport } from './components/LiveTransport'
import { Notifications, PerfStats } from './components/Notifications'
import { ProcessingOverlay } from './components/ProcessingOverlay'
import { SettingsPanel } from './components/SettingsPanel'
import { SoundstageLegend, SoundstagePanel } from './components/SoundstagePanel'
import { SpectrumView } from './components/SpectrumView'
import { StemPanel } from './components/StemPanel'
import { TopBar } from './components/TopBar'
import { TransportBar } from './components/TransportBar'
import { WelcomePanel } from './components/WelcomePanel'
import { PanelIcon } from './components/icons'
import { useFullscreen } from './hooks/useFullscreen'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { useStageViewport } from './hooks/useStageViewport'
import { UniverseCanvas } from './scenes/UniverseCanvas'
import { useLiveStore } from './state/liveStore'
import { usePlayerStore } from './state/playerStore'
import { useUiStore } from './state/uiStore'

export default function App() {
  const fullscreen = useFullscreen()
  useKeyboardShortcuts(fullscreen.toggle)
  useControlsFocus()
  const hidden = useUiStore((s) => s.controlsHidden)
  const hasTrack = usePlayerStore((s) => s.status !== 'empty')
  const live = usePlayerStore((s) => s.track?.source === 'live')
  const jobIdle = useUiStore((s) => s.job.phase === 'idle' || s.job.phase === 'cancelled')
  const leftOpen = useUiStore((s) => s.leftPanelOpen)
  const rightOpen = useUiStore((s) => s.viewMode === 'spectrum' ? s.spectrumSettingsOpen : s.rightPanelOpen)
  const togglePanel = useUiStore((s) => s.togglePanel)
  const soundstage = useUiStore((s) => s.viewMode === 'soundstage')
  const spectrum = useUiStore((s) => s.viewMode === 'spectrum')
  const liveMode = useLiveStore((s) => s.active?.mode ?? null)
  const stageArea = useStageViewport(soundstage, hasTrack)

  return (
    <div className="relative h-full w-full overflow-hidden">
      <main
        className="absolute inset-0 z-0 bg-[#05030f]"
        aria-label={soundstage ? '3D soundstage' : spectrum ? 'Frequency spectrum' : '3D music universe'}
      >
        {soundstage ? (
          <p className="sr-only">
            An interactive 3D soundstage. Each instrument is placed from left to right by its measured stereo position and
            from bottom to top by its frequency range, from 20 hertz to 22 kilohertz. Front to back is an estimate of depth.
            The Soundstage panel has a table with the same information as text.
          </p>
        ) : spectrum ? (
          <p className="sr-only">
            In 3D, the Spectrum is a waterfall: the newest frequency graph is at the front and older ones move back
            over time. Colour shows the loudest part, each part, or the level. Select a signal or switch to Flat for a
            detailed frequency chart. A text readout and octave-band table give the levels and the loudest parts.
          </p>
        ) : (
          <p className="sr-only">
            {live && liveMode === 'mix'
              ? 'An interactive 3D scene. The live input is shown as one combined shape around a central star, because Live Mix does not separate instruments.'
              : live
                ? 'An interactive 3D scene. Each part of the live input is shown as its own animated shape around a central star. Use the Instruments panel to select or hide them with the keyboard.'
                : 'An interactive 3D scene. Each instrument of the loaded song is shown as its own animated shape around a central star. Use the Instruments panel to select, solo, mute or hide instruments with the keyboard.'}
          </p>
        )}
        <div className="absolute inset-0" style={{ visibility: spectrum ? 'hidden' : 'visible' }}>
          <UniverseCanvas />
        </div>
      </main>

      {/* Hidden controls stay mounted, so every panel choice, setting and selection is kept. */}
      <div id="app-controls" className={`pointer-events-none absolute inset-0 z-10 flex flex-col gap-3 ${hidden ? '' : 'p-3'}`}>
        <div className="contents" hidden={hidden}>
          <TopBar />
        </div>
        <div className="relative flex min-h-0 flex-1 items-start justify-between gap-3">
          <div className={`flex h-full min-h-0 flex-col gap-2 ${spectrum ? 'max-md:absolute max-md:left-0 max-md:z-10' : ''}`} hidden={hidden}>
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
          {soundstage && (
            <div ref={stageArea.areaRef} className="flex min-w-0 flex-1 flex-col items-center justify-end self-stretch">
              {hasTrack && (
                <div ref={stageArea.legendRef} className="max-w-full" hidden={hidden}>
                  <SoundstageLegend />
                </div>
              )}
            </div>
          )}
          {spectrum && (
            <div className={`flex min-h-0 min-w-0 flex-1 self-stretch ${hidden ? '' : 'max-md:pt-10'}`}>
              <SpectrumView />
            </div>
          )}
          <div className={`flex max-h-full min-h-0 flex-col items-end gap-2 ${spectrum ? 'max-xl:absolute max-xl:right-0 max-xl:z-10' : ''}`} hidden={hidden}>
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
            <div
              id="right-panel"
              className="pointer-events-auto flex min-h-0 flex-col gap-2 overflow-y-auto rounded-2xl"
              hidden={!rightOpen}
            >
              {soundstage && <SoundstagePanel />}
              <SettingsPanel />
            </div>
          </div>
        </div>
        <div className="contents" hidden={hidden}>
          {live ? <LiveTransport /> : <TransportBar />}
        </div>
      </div>

      {hidden && <ControlsRestore live={live} />}
      {!hasTrack && jobIdle && <WelcomePanel />}
      <ProcessingOverlay />
      <PerfStats />
      <Notifications />
      <DropZone />
      <HelpDialog />
      <LiveInputDialog />
    </div>
  )
}
