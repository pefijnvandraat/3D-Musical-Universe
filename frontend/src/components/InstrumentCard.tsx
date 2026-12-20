import { useRef } from 'react'
import { analysisEngine } from '../app/controller'
import { hzToNote } from '../audio/analysis/dsp'
import { PITCHED_KINDS } from '../audio/types'
import { useAnimationFrame } from '../hooks/useAnimationFrame'
import { paletteFor } from '../instruments/palettes'
import { getInstrument } from '../instruments/registry'
import { useSettingsStore } from '../state/settingsStore'
import { isAudible, useStemsStore } from '../state/stemsStore'
import { useUiStore } from '../state/uiStore'
import { CameraIcon, CloseIcon, EyeIcon, EyeOffIcon } from './icons'

function Bar({ label, barRef, color }: { label: string; barRef: React.RefObject<HTMLSpanElement | null>; color: string }) {
  return (
    <div className="flex items-center gap-2 text-[0.7rem] text-white/65">
      <span className="w-14">{label}</span>
      <div className="meter flex-1" aria-hidden="true">
        <span ref={barRef} style={{ background: color }} />
      </div>
    </div>
  )
}

/** Details for the selected instrument, with separate Audio and Visual controls. */
export function InstrumentCard() {
  const selectedId = useStemsStore((s) => s.selectedId)
  const stems = useStemsStore((s) => s.stems)
  const stem = stems.find((s) => s.id === selectedId)
  const theme = useSettingsStore((s) => s.theme)
  const toggleMute = useStemsStore((s) => s.toggleMute)
  const toggleSolo = useStemsStore((s) => s.toggleSolo)
  const toggleVisible = useStemsStore((s) => s.toggleVisible)
  const select = useStemsStore((s) => s.select)
  const restoreMix = useStemsStore((s) => s.restoreMix)
  const requestFocus = useUiStore((s) => s.requestFocus)

  const levelRef = useRef<HTMLSpanElement>(null)
  const lowRef = useRef<HTMLSpanElement>(null)
  const midRef = useRef<HTMLSpanElement>(null)
  const highRef = useRef<HTMLSpanElement>(null)
  const pitchRef = useRef<HTMLSpanElement>(null)
  const onsetRef = useRef<HTMLSpanElement>(null)

  useAnimationFrame(() => {
    if (!stem) return
    const f = analysisEngine.getFeatures(stem.id)
    if (!f) return
    const set = (r: React.RefObject<HTMLSpanElement | null>, v: number) => {
      if (r.current) r.current.style.transform = `scaleX(${v.toFixed(3)})`
    }
    set(levelRef, f.level)
    set(lowRef, f.low)
    set(midRef, f.mid)
    set(highRef, f.high)
    if (pitchRef.current) {
      if (!PITCHED_KINDS.has(stem.kind)) pitchRef.current.textContent = 'Not estimated for this part'
      else if (f.pitchHz !== null) {
        const n = hzToNote(f.pitchHz)
        pitchRef.current.textContent = `about ${n.name} (${Math.round(f.pitchHz)} Hz)`
      } else pitchRef.current.textContent = 'No stable pitch right now'
    }
    if (onsetRef.current) onsetRef.current.style.opacity = String(0.25 + f.pulse * 0.75)
  }, !!stem)

  if (!stem) return null
  const palette = paletteFor(theme, stem.kind)
  const definition = getInstrument(stem.kind)
  const audible = isAudible(stem, stems)
  const anyChange = stems.some((s) => s.muted || s.solo)

  return (
    <section
      aria-labelledby="instrument-card-title"
      className="glass pointer-events-auto w-72 rounded-2xl p-3"
      data-testid="instrument-card"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 id="instrument-card-title" className="flex items-center gap-2 text-base font-semibold text-white">
            <span aria-hidden="true" className="h-3 w-3 rounded-full" style={{ background: palette.primary, boxShadow: `0 0 12px ${palette.primary}` }} />
            {stem.label}
          </h2>
          <p className="text-[0.72rem] text-white/60">{definition.visual}</p>
        </div>
        <button type="button" className="icon-btn" onClick={() => select(null)} aria-label="Close instrument details">
          <CloseIcon />
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-1.5" aria-hidden="true">
        <Bar label="Level" barRef={levelRef} color={palette.primary} />
        <Bar label="Low" barRef={lowRef} color={palette.secondary} />
        <Bar label="Mid" barRef={midRef} color={palette.primary} />
        <Bar label="High" barRef={highRef} color={palette.accent} />
        <div className="flex items-center gap-2 text-[0.7rem] text-white/65">
          <span className="w-14">Hits</span>
          <span ref={onsetRef} className="h-2.5 w-2.5 rounded-full" style={{ background: palette.accent, opacity: 0.25 }} />
        </div>
      </div>
      <p className="mt-2 text-[0.72rem] text-white/70">
        Pitch: <span ref={pitchRef}>-</span>
      </p>
      <p className="text-[0.65rem] text-white/45">Pitch is an approximate estimate, not a note transcription.</p>

      <div className="mt-3 rounded-xl bg-white/5 p-2">
        <p className="mb-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-white/55">
          Audio {audible ? '' : '- currently silent'}
        </p>
        <div className="flex gap-1.5">
          <button type="button" className="btn flex-1" aria-pressed={stem.solo} onClick={() => toggleSolo(stem.id)}>
            {stem.solo ? 'Unsolo' : 'Solo'}
          </button>
          <button type="button" className="btn flex-1" aria-pressed={stem.muted} onClick={() => toggleMute(stem.id)}>
            {stem.muted ? 'Unmute' : 'Mute'}
          </button>
          <button type="button" className="btn flex-1" onClick={restoreMix} disabled={!anyChange}>
            Full mix
          </button>
        </div>
      </div>
      <div className="mt-2 rounded-xl bg-white/5 p-2">
        <p className="mb-1.5 text-[0.65rem] font-semibold uppercase tracking-[0.14em] text-white/55">Visual</p>
        <div className="flex gap-1.5">
          <button type="button" className="btn flex-1" onClick={() => requestFocus()}>
            <CameraIcon /> Focus
          </button>
          <button type="button" className="btn flex-1" aria-pressed={!stem.visible} onClick={() => toggleVisible(stem.id)}>
            {stem.visible ? <EyeOffIcon /> : <EyeIcon />} {stem.visible ? 'Hide' : 'Show'}
          </button>
        </div>
      </div>
    </section>
  )
}
