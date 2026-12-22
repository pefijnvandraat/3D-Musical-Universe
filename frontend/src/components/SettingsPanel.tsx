import { useId } from 'react'
import { THEMES, type ThemeId } from '../instruments/palettes'
import { STAGE_PERSPECTIVE_LABELS } from '../scenes/soundstage/stageLayout'
import { useSettingsStore, type Complexity, type VisualSettings } from '../state/settingsStore'
import { useUiStore, type StagePerspective } from '../state/uiStore'

type NumericKey = 'particleDensity' | 'animationIntensity' | 'bloomIntensity' | 'cameraSpeed' | 'sensitivity' | 'stageResponse'

function Slider({
  setting,
  label,
  min,
  max,
  step,
  format,
  valueText = format,
  hint,
}: {
  setting: NumericKey
  label: string
  min: number
  max: number
  step: number
  format: (v: number) => string
  /** Spoken value, when the visible one is abbreviated. */
  valueText?: (v: number) => string
  hint?: string
}) {
  const id = useId()
  const hintId = useId()
  const value = useSettingsStore((s) => s[setting])
  const update = useSettingsStore((s) => s.update)
  const fill = ((value - min) / (max - min)) * 100
  return (
    <div>
      <label htmlFor={id} className="field-label">
        <span>{label}</span>
        <span className="tabular-nums text-white/60">{format(value)}</span>
      </label>
      <input
        id={id}
        type="range"
        className="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText(value)}
        aria-describedby={hint ? hintId : undefined}
        data-testid={`setting-${setting}`}
        style={{ ['--fill' as string]: `${fill}%` }}
        onChange={(e) => update({ [setting]: Number(e.target.value) } as Partial<VisualSettings>)}
      />
      {hint && (
        <p id={hintId} className="mt-1 text-[0.68rem] leading-snug text-white/55">
          {hint}
        </p>
      )}
    </div>
  )
}

type ToggleKey = 'autoOrbit' | 'adaptiveQuality' | 'showLabels' | 'showStats' | 'stageShowDepth' | 'stageShowGrid'

function Toggle({ setting, label }: { setting: ToggleKey; label: string }) {
  const value = useSettingsStore((s) => s[setting])
  const update = useSettingsStore((s) => s.update)
  return (
    <label className="flex cursor-pointer items-center justify-between gap-2 text-[0.78rem] text-white/80">
      {label}
      <input
        type="checkbox"
        role="switch"
        checked={value}
        onChange={(e) => update({ [setting]: e.target.checked } as Partial<VisualSettings>)}
        className="h-4 w-8 cursor-pointer appearance-none rounded-full bg-white/15 transition before:block before:h-4 before:w-4 before:rounded-full before:bg-white before:transition checked:bg-violet-500 checked:before:translate-x-4"
      />
    </label>
  )
}

const pct = (v: number) => `${Math.round(v * 100)}%`
const times = (v: number) => `${v.toFixed(2)}x`
const seconds = (v: number) => `${v.toFixed(2)} s`
const secondsText = (v: number) => `${v.toFixed(2)} seconds`

const PERSPECTIVES: StagePerspective[] = ['front', 'top', 'side']

/** Soundstage display options. They only change the picture; the audio mix is never touched. */
function SoundstageSettings() {
  const perspective = useUiStore((s) => s.stagePerspective)
  const setPerspective = useUiStore((s) => s.setStagePerspective)
  return (
    <div className="flex flex-col gap-3 border-b border-white/10 pb-3" data-testid="soundstage-settings">
      <div>
        <p id="stage-perspective-label" className="field-label">
          Perspective
        </p>
        <div role="group" aria-labelledby="stage-perspective-label" className="flex gap-1 rounded-xl bg-white/5 p-1">
          {PERSPECTIVES.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={perspective === p}
              title={STAGE_PERSPECTIVE_LABELS[p].description}
              onClick={() => setPerspective(p)}
              className={`flex-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
                perspective === p ? 'bg-white/20 text-white shadow' : 'text-white/70 hover:bg-white/10 hover:text-white'
              }`}
            >
              {STAGE_PERSPECTIVE_LABELS[p].name}
            </button>
          ))}
        </div>
      </div>
      <Toggle setting="stageShowDepth" label="Depth (estimate)" />
      <Toggle setting="stageShowGrid" label="Grid and axis labels" />
      <Slider
        setting="stageResponse"
        label="Response time"
        min={0.15}
        max={3}
        step={0.05}
        format={seconds}
        valueText={secondsText}
        hint="How quickly position and width follow the music. Longer is steadier."
      />
    </div>
  )
}

export function SettingsPanel() {
  const themeId = useId()
  const complexityId = useId()
  const theme = useSettingsStore((s) => s.theme)
  const complexity = useSettingsStore((s) => s.complexity)
  const update = useSettingsStore((s) => s.update)
  const reset = useSettingsStore((s) => s.reset)
  const quality = useUiStore((s) => s.quality)
  const requestCameraReset = useUiStore((s) => s.requestCameraReset)
  const soundstage = useUiStore((s) => s.viewMode === 'soundstage')
  const spectrum = useUiStore((s) => s.viewMode === 'spectrum')

  return (
    <section
      aria-labelledby="settings-heading"
      className="glass pointer-events-auto flex w-72 shrink-0 flex-col gap-3 rounded-2xl p-3"
    >
      <h2 id="settings-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-white/70">
        {soundstage ? 'Soundstage display' : spectrum ? 'Spectrum display' : 'Visualization'}
      </h2>
      {soundstage && <SoundstageSettings />}
      {!soundstage && !spectrum && <Slider setting="particleDensity" label="Particle density" min={0.25} max={1.5} step={0.05} format={pct} />}
      {!soundstage && !spectrum && <Slider setting="animationIntensity" label="Animation intensity" min={0} max={2} step={0.05} format={pct} />}
      <Slider setting="bloomIntensity" label="Bloom (glow)" min={0} max={3} step={0.05} format={times} />
      <Slider setting="cameraSpeed" label="Camera speed" min={0} max={2} step={0.05} format={times} />
      {!spectrum && <Slider setting="sensitivity" label="Visual sensitivity" min={0.25} max={3} step={0.05} format={times} />}

      <div>
        <label htmlFor={themeId} className="field-label">
          Colour theme
        </label>
        <select id={themeId} className="select" value={theme} onChange={(e) => update({ theme: e.target.value as ThemeId })}>
          {Object.values(THEMES).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      {!soundstage && !spectrum && (
        <div>
          <label htmlFor={complexityId} className="field-label">
            <span>Scene complexity</span>
            <span className="text-white/55">now: {quality}</span>
          </label>
          <select
            id={complexityId}
            className="select"
            value={complexity}
            onChange={(e) => update({ complexity: e.target.value as Complexity })}
          >
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </div>
      )}

      <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
        {!soundstage && !spectrum && <Toggle setting="autoOrbit" label="Automatic camera orbit" />}
        {!spectrum && <Toggle setting="adaptiveQuality" label="Adapt quality to frame rate" />}
        <Toggle setting="showLabels" label="Instrument labels" />
        <Toggle setting="showStats" label="Show frame rate" />
      </div>
      <div className="flex gap-2 border-t border-white/10 pt-3">
        <button type="button" className="btn flex-1" onClick={requestCameraReset} title="Reset camera (R)">
          Reset camera
        </button>
        <button type="button" className="btn flex-1" onClick={reset}>
          Reset settings
        </button>
      </div>
    </section>
  )
}
