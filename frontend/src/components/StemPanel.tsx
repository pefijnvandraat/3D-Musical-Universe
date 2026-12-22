import { useRef } from 'react'
import { analysisEngine } from '../app/controller'
import { paletteFor } from '../instruments/palettes'
import { getInstrument } from '../instruments/registry'
import { useAnimationFrame } from '../hooks/useAnimationFrame'
import { useLiveStore } from '../state/liveStore'
import { usePlayerStore } from '../state/playerStore'
import { useSettingsStore } from '../state/settingsStore'
import { isAudible, useStemsStore, type StemUiState } from '../state/stemsStore'
import { EyeIcon, EyeOffIcon } from './icons'

function StemRow({
  stem,
  audible,
  selected,
  index,
  live,
}: {
  stem: StemUiState
  audible: boolean
  selected: boolean
  index: number
  live: boolean
}) {
  const theme = useSettingsStore((s) => s.theme)
  const color = paletteFor(theme, stem.kind).primary
  const toggleMute = useStemsStore((s) => s.toggleMute)
  const toggleSolo = useStemsStore((s) => s.toggleSolo)
  const toggleVisible = useStemsStore((s) => s.toggleVisible)
  const select = useStemsStore((s) => s.select)
  const meterRef = useRef<HTMLSpanElement>(null)
  const visual = getInstrument(stem.kind).visual

  useAnimationFrame(() => {
    const f = analysisEngine.getFeatures(stem.id)
    if (meterRef.current) meterRef.current.style.transform = `scaleX(${f ? f.level.toFixed(3) : 0})`
  })

  return (
    <li
      className={`rounded-xl border px-2.5 py-1.5 transition ${
        selected ? 'border-white/35 bg-white/10' : 'border-transparent hover:bg-white/5'
      }`}
      data-testid={`stem-row-${stem.id}`}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => select(selected ? null : stem.id)}
          aria-pressed={selected}
          aria-label={`Select ${stem.label} (${visual})`}
          title={`${visual} - key ${index + 1}`}
        >
          <span
            aria-hidden="true"
            className="h-3 w-3 shrink-0 rounded-full"
            style={{ background: color, boxShadow: `0 0 10px ${color}` }}
          />
          <span className={`truncate text-sm font-medium ${audible ? 'text-white' : 'text-white/45'}`}>{stem.label}</span>
        </button>
        {!live && (
          <>
            <button
              type="button"
              className="icon-btn is-solo"
              aria-pressed={stem.solo}
              aria-label={`Solo ${stem.label}`}
              title="Solo: hear only this (and other soloed) parts"
              onClick={() => toggleSolo(stem.id)}
            >
              S
            </button>
            <button
              type="button"
              className="icon-btn is-mute"
              aria-pressed={stem.muted}
              aria-label={`Mute ${stem.label}`}
              title="Mute: silence this part"
              onClick={() => toggleMute(stem.id)}
            >
              M
            </button>
          </>
        )}
        <button
          type="button"
          className={`icon-btn ${stem.visible ? '' : 'is-hidden-visual'}`}
          aria-pressed={!stem.visible}
          aria-label={`Hide ${stem.label} visual`}
          title={stem.visible ? 'Hide the visual (sound is unchanged)' : 'Show the visual'}
          onClick={() => toggleVisible(stem.id)}
        >
          {stem.visible ? <EyeIcon /> : <EyeOffIcon />}
        </button>
      </div>
      <div className="meter mt-1" aria-hidden="true">
        <span ref={meterRef} style={{ background: `linear-gradient(90deg, ${color}55, ${color})` }} />
      </div>
    </li>
  )
}

export function StemPanel() {
  const stems = useStemsStore((s) => s.stems)
  const selectedId = useStemsStore((s) => s.selectedId)
  const hasSelection = stems.some((s) => s.id === selectedId)
  const restoreMix = useStemsStore((s) => s.restoreMix)
  const changed = stems.some((s) => s.muted || s.solo)
  const live = usePlayerStore((s) => s.track?.source === 'live')
  const liveMode = useLiveStore((s) => s.active?.mode ?? null)

  return (
    <section aria-labelledby="stems-heading" className="glass pointer-events-auto flex min-h-[9rem] w-72 shrink flex-col rounded-2xl p-3">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="stems-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-white/70">
          Instruments
        </h2>
        {!live && (
          <button type="button" className="btn px-2 py-1 text-xs" onClick={restoreMix} disabled={!changed}>
            Restore full mix
          </button>
        )}
      </div>
      {stems.length === 0 ? (
        <p className="text-sm text-white/60">Upload a song or start the demo to see its instruments here.</p>
      ) : (
        <ul className="-mx-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto pr-1" aria-label="Available instruments">
          {stems.map((stem, i) => (
            <StemRow
              key={stem.id}
              stem={stem}
              index={i}
              audible={isAudible(stem, stems)}
              selected={selectedId === stem.id}
              live={live}
            />
          ))}
        </ul>
      )}
      {live ? (
        <p className="mt-2 border-t border-white/10 pt-2 text-[0.7rem] leading-relaxed text-white/55" data-testid="live-stem-note">
          {liveMode === 'ai'
            ? 'These parts are separated live by the AI on this computer and appear a few seconds after the sound.'
            : liveMode === 'studio'
              ? 'Each part is an input channel you named in Input settings. Nothing is guessed from the sound.'
              : 'The live input is one whole mix. Instruments are not separated in Live Mix.'}{' '}
          The input is not played through your speakers, so there is no Solo or Mute. The eye only shows or hides the{' '}
          <em>visual</em>.
        </p>
      ) : (
        <p className="mt-2 border-t border-white/10 pt-2 text-[0.7rem] leading-relaxed text-white/55" hidden={hasSelection}>
          <strong className="text-white/75">S</strong>olo and <strong className="text-white/75">M</strong>ute change what
          you <em>hear</em>. The eye only shows or hides the <em>visual</em>. Click a name or a shape to select it.
        </p>
      )}
    </section>
  )
}
