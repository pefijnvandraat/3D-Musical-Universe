import { useEffect, useState } from 'react'
import { analysisEngine } from '../app/controller'
import type { SoundstageFeatures } from '../audio/analysis/soundstage'
import { paletteFor } from '../instruments/palettes'
import { formatHz } from '../scenes/soundstage/stageLayout'
import { useLiveStore } from '../state/liveStore'
import { usePlayerStore } from '../state/playerStore'
import { useSettingsStore } from '../state/settingsStore'
import { useStemsStore } from '../state/stemsStore'
import {
  DEPTH_CAVEAT,
  DEPTH_CAVEAT_LIVE,
  describeDepth,
  describePan,
  describeRange,
  describeWidth,
  evidenceNotes,
  stageAudibility,
  type CellText,
  type StageAudibility,
} from './soundstageText'

interface StageRow {
  id: string
  label: string
  color: string
  audibility: StageAudibility
  heard: boolean
  position: CellText
  range: CellText
  depth: CellText
  notes: string[]
}

function widthText(f: SoundstageFeatures, live: boolean): string {
  if (f.evidence === 'mono-file') return live ? 'no width (mono input)' : 'no width (mono file)'
  if (f.evidence === 'identical') return 'no width (identical)'
  return describeWidth(f.overallWidth)
}

function buildRows(): StageRow[] {
  const { stems } = useStemsStore.getState()
  const theme = useSettingsStore.getState().theme
  const live = usePlayerStore.getState().track?.source === 'live'
  const studio = live && useLiveStore.getState().active?.mode === 'studio'
  const rows: StageRow[] = []
  for (const stem of stems) {
    const f = analysisEngine.getStage(stem.id)
    if (!f) continue
    const heard = f.audibleTime > 0
    rows.push({
      id: stem.id,
      label: stem.label,
      color: paletteFor(theme, stem.kind).primary,
      audibility: stageAudibility(stem, stems, f.level),
      heard,
      position: heard ? { main: describePan(f.centerPan), detail: widthText(f, live) } : { main: 'Not heard yet', detail: '' },
      range: describeRange(f),
      depth: describeDepth(f),
      notes: evidenceNotes(f, live, studio),
    })
  }
  return rows
}

function Cell({ text }: { text: CellText }) {
  return (
    <td>
      {text.main}
      {text.detail && (
        <>
          <span className="sr-only">, </span>
          <span className="block text-white/60">{text.detail}</span>
        </>
      )}
    </td>
  )
}

/**
 * Snapshot of every stem's Soundstage reading, refreshed twice a second.
 * Deliberately not a live region: the values change constantly while music plays.
 */
function useStageRows(): StageRow[] {
  const stems = useStemsStore((s) => s.stems)
  const theme = useSettingsStore((s) => s.theme)
  const [rows, setRows] = useState<StageRow[]>(buildRows)
  useEffect(() => {
    let last = ''
    const update = () => {
      const next = buildRows()
      const key = JSON.stringify(next)
      if (key !== last) {
        last = key
        setRows(next)
      }
    }
    update()
    const timer = window.setInterval(update, 500)
    return () => window.clearInterval(timer)
  }, [stems, theme])
  return rows
}

const AUDIBILITY_STYLE: Record<StageAudibility, string> = {
  Audible: 'text-emerald-300',
  Silent: 'text-white/55',
  Muted: 'text-rose-300',
  Hidden: 'text-white/45',
}

/** The Soundstage readings as text: a semantic data table plus notes on what could not be measured. */
export function SoundstagePanel() {
  const rows = useStageRows()
  const live = usePlayerStore((s) => s.track?.source === 'live')
  const topHz = analysisEngine.stageLayout?.topHz ?? 22000
  const noted = rows.filter((r) => r.notes.length > 0)
  return (
    <section
      aria-labelledby="soundstage-heading"
      className="glass pointer-events-auto flex w-72 shrink-0 flex-col gap-2 rounded-2xl p-3"
      data-testid="soundstage-panel"
    >
      <h2 id="soundstage-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-white/70">
        Soundstage
      </h2>
      <p className="text-[0.72rem] leading-snug text-white/70">
        Measured: left/right position, stereo width and frequency range (20 Hz to {formatHz(topHz)}). Estimated: depth.{' '}
        {live
          ? 'This view only analyses the live input; nothing is played back, recorded or changed.'
          : 'This view only analyses the sound; the mix you hear does not change.'}
      </p>
      {rows.length === 0 ? (
        <p className="text-[0.72rem] text-white/60">Load a song, the demo or a live input to see where each part sits.</p>
      ) : (
        <>
          <div
            role="region"
            aria-labelledby="soundstage-table-caption"
            tabIndex={0}
            className="overflow-x-auto rounded-lg bg-white/5 focus-visible:outline-2 focus-visible:outline-violet-400"
          >
            <table className="stage-table" data-testid="soundstage-table">
              <caption id="soundstage-table-caption">Where each part sits, updated twice a second while sound plays</caption>
              <thead>
                <tr>
                  <th scope="col">Part</th>
                  <th scope="col">Position and width</th>
                  <th scope="col">Range</th>
                  <th scope="col">Depth (estimate)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} data-stem={r.id}>
                    <th scope="row">
                      <span className="flex items-center gap-1.5">
                        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.color }} />
                        {r.label}
                      </span>
                      <span className="sr-only">, </span>
                      <span className={`block font-normal ${AUDIBILITY_STYLE[r.audibility]}`}>{r.audibility}</span>
                    </th>
                    <Cell text={r.position} />
                    <Cell text={r.range} />
                    <Cell text={r.depth} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {noted.length > 0 && (
            <div>
              <h3 className="text-[0.66rem] font-semibold uppercase tracking-[0.14em] text-white/55">Limits of the evidence</h3>
              <ul className="mt-1 space-y-1 text-[0.7rem] leading-snug text-white/70" data-testid="soundstage-notes">
                {noted.map((r) => (
                  <li key={r.id} data-stem={r.id}>
                    <strong className="text-white/85">{r.label}:</strong> {r.notes.join(' ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <p className="text-[0.68rem] leading-snug text-white/55">{live ? DEPTH_CAVEAT_LIVE : DEPTH_CAVEAT}</p>
    </section>
  )
}

/** Compact key over the scene: what the three directions mean and which parts you can hear right now. */
export function SoundstageLegend() {
  const rows = useStageRows()
  const showDepth = useSettingsStore((s) => s.stageShowDepth)
  const live = usePlayerStore((s) => s.track?.source === 'live')
  const topHz = analysisEngine.stageLayout?.topHz ?? 22000
  return (
    <section
      aria-labelledby="soundstage-legend-title"
      className="glass pointer-events-auto max-w-xl rounded-xl px-3 py-2 text-[0.7rem] text-white/75"
      data-testid="soundstage-legend"
    >
      <h2 id="soundstage-legend-title" className="sr-only">
        Soundstage legend
      </h2>
      <p className="flex flex-wrap gap-x-3 gap-y-0.5">
        <span>
          <span aria-hidden="true">← </span>Left to right<span aria-hidden="true"> →</span>: stereo position
        </span>
        <span>
          <span aria-hidden="true">↑ </span>Low to high: 20 Hz to {formatHz(topHz)}
        </span>
        <span>{showDepth ? 'Front to back: depth estimate' : 'Depth estimate hidden'}</span>
        <span>Brighter = louder, wider = wider stereo</span>
      </p>
      {rows.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5" aria-label={live ? 'What the input picks up' : 'What you hear'}>
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-1" data-stem={r.id}>
              <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: r.color, opacity: r.audibility === 'Audible' ? 1 : 0.4 }} />
              <span className="text-white/85">{r.label}</span>
              <span className={AUDIBILITY_STYLE[r.audibility]}>{r.audibility.toLowerCase()}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
