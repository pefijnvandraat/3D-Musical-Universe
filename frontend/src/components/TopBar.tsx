import { useRef, type ChangeEvent, type ReactElement } from 'react'
import { loadDemo, openFile, openLiveDialog } from '../app/controller'
import { ACCEPT_ATTRIBUTE } from '../audio/fileValidation'
import { useFullscreen } from '../hooks/useFullscreen'
import { useLiveStore } from '../state/liveStore'
import { useSettingsStore } from '../state/settingsStore'
import { useUiStore, type ViewMode } from '../state/uiStore'
import { PRESET_ORDER, PRESETS } from '../scenes/presets'
import { CollapseIcon, ControlsIcon, ExpandIcon, HelpIcon, MicIcon, SparkIcon, UploadIcon } from './icons'

const VIEW_OPTIONS: { id: ViewMode; name: string; description: string }[] = [
  { id: 'universe', name: 'Universe', description: 'Each instrument as its own animated shape around a central star' },
  { id: 'soundstage', name: 'Soundstage', description: 'Each instrument placed by stereo position, frequency and estimated depth' },
  { id: 'spectrum', name: 'Spectrum', description: 'A waterfall of the frequency spectrum over time, coloured by the loudest part' },
]

export function useFilePicker(): { open: () => void; input: ReactElement } {
  const ref = useRef<HTMLInputElement>(null)
  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void openFile(file)
  }
  return {
    open: () => ref.current?.click(),
    input: (
      <input
        ref={ref}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="file-input"
        onChange={onChange}
      />
    ),
  }
}

export function TopBar() {
  const picker = useFilePicker()
  const preset = useSettingsStore((s) => s.preset)
  const applyPreset = useSettingsStore((s) => s.applyPreset)
  const backend = useUiStore((s) => s.backend)
  const health = useUiStore((s) => s.health)
  const busy = useUiStore((s) => !['idle', 'ready', 'error', 'cancelled'].includes(s.job.phase))
  const setHelpOpen = useUiStore((s) => s.setHelpOpen)
  const viewMode = useUiStore((s) => s.viewMode)
  const setViewMode = useUiStore((s) => s.setViewMode)
  const toggleControls = useUiStore((s) => s.toggleControls)
  const fullscreen = useFullscreen()
  const live = useLiveStore((s) => s.status === 'live')

  const backendLabel =
    backend === 'online'
      ? `AI separation ready (${health?.device_name ?? health?.device ?? 'CPU'})`
      : backend === 'offline'
        ? 'AI separation offline'
        : 'Checking AI separation'

  return (
    <header className="glass pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl px-4 py-2 max-sm:gap-1 max-sm:px-2">
      <div className="flex items-center gap-2">
        <img src="/favicon.svg" alt="" className="h-7 w-7" />
        <h1 className="text-[0.98rem] font-semibold tracking-wide text-white">
          Music Universe <span className="bg-gradient-to-r from-violet-400 to-cyan-300 bg-clip-text text-transparent">3D</span>
        </h1>
      </div>

      <div className="flex items-center gap-2 max-sm:order-2 max-sm:w-full max-sm:flex-wrap max-sm:gap-1 max-sm:[&>.btn]:flex-1 max-sm:[&>.btn]:px-1 max-sm:[&>.btn]:text-xs max-sm:[&_svg]:hidden">
        <button type="button" className="btn btn-primary" onClick={picker.open} disabled={busy}>
          <UploadIcon /> Upload music
        </button>
        <button type="button" className="btn" onClick={() => void loadDemo()} disabled={busy}>
          <SparkIcon /> Demo signals
        </button>
        <button
          type="button"
          className={`btn ${live ? 'border-rose-400/50 text-rose-100' : ''}`}
          onClick={openLiveDialog}
          disabled={busy}
          aria-haspopup="dialog"
          title="Analyse a microphone, audio interface or mixing desk as it plays"
          data-testid="live-open"
        >
          <MicIcon /> Live input{live ? ' (on)' : ''}
        </button>
        {picker.input}
      </div>

      <div role="group" aria-label="View" className="flex items-center gap-1 rounded-xl bg-white/5 p-1 max-sm:order-3 max-sm:w-full max-sm:[&>button]:flex-1" data-testid="view-switch">
        {VIEW_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={viewMode === option.id}
            title={`${option.description} (V switches views)`}
            onClick={() => setViewMode(option.id)}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              viewMode === option.id ? 'bg-white/20 text-white shadow' : 'text-white/70 hover:bg-white/10 hover:text-white'
            }`}
          >
            {option.name}
          </button>
        ))}
      </div>

      <div role="radiogroup" aria-label="Visualization preset" className="flex items-center gap-1 rounded-xl bg-white/5 p-1 max-sm:order-4 max-sm:w-full max-sm:[&>button]:flex-1 max-sm:[&>button]:px-1 max-sm:[&>button]:text-[10px]">
        {PRESET_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={preset === id}
            title={PRESETS[id].description}
            onClick={() => applyPreset(id)}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              preset === id ? 'bg-white/20 text-white shadow' : 'text-white/70 hover:bg-white/10 hover:text-white'
            }`}
          >
            {PRESETS[id].name}
          </button>
        ))}
      </div>

      <div className="ml-auto flex items-center gap-2">
        <span
          className="hidden items-center gap-1.5 rounded-full bg-white/5 px-2.5 py-1 text-[0.7rem] text-white/75 md:inline-flex"
          data-testid="backend-status"
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${
              backend === 'online' ? 'bg-emerald-400' : backend === 'offline' ? 'bg-rose-400' : 'bg-amber-300'
            }`}
          />
          {backendLabel}
        </span>
        <button
          type="button"
          className="icon-btn"
          onClick={toggleControls}
          aria-label="Hide controls"
          aria-expanded={true}
          title="Hide all controls so the view fills the window (C)"
          data-testid="controls-hide"
        >
          <ControlsIcon />
        </button>
        {fullscreen.supported && (
          <button
            type="button"
            className="icon-btn"
            onClick={fullscreen.toggle}
            aria-label={fullscreen.isFullscreen ? 'Exit full screen' : 'Enter full screen'}
            aria-pressed={fullscreen.isFullscreen}
            title="Full screen (F)"
          >
            {fullscreen.isFullscreen ? <CollapseIcon /> : <ExpandIcon />}
          </button>
        )}
        <button type="button" className="icon-btn" onClick={() => setHelpOpen(true)} aria-label="Help" title="Help (H)">
          <HelpIcon />
        </button>
      </div>
    </header>
  )
}
