import { useId } from 'react'
import { THEMES, type ThemeId } from '../instruments/palettes'
import { useSettingsStore, type Complexity, type VisualSettings } from '../state/settingsStore'
import { useUiStore } from '../state/uiStore'

type NumericKey = 'particleDensity' | 'animationIntensity' | 'bloomIntensity' | 'cameraSpeed' | 'sensitivity'

function Slider({
  setting,
  label,
  min,
  max,
  step,
  format,
}: {
  setting: NumericKey
  label: string
  min: number
  max: number
  step: number
  format: (v: number) => string
}) {
  const id = useId()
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
        aria-valuetext={format(value)}
        data-testid={`setting-${setting}`}
        style={{ ['--fill' as string]: `${fill}%` }}
        onChange={(e) => update({ [setting]: Number(e.target.value) } as Partial<VisualSettings>)}
      />
    </div>
  )
}

function Toggle({ setting, label }: { setting: 'autoOrbit' | 'adaptiveQuality' | 'showLabels' | 'showStats'; label: string }) {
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

export function SettingsPanel() {
  const themeId = useId()
  const complexityId = useId()
  const theme = useSettingsStore((s) => s.theme)
  const complexity = useSettingsStore((s) => s.complexity)
  const update = useSettingsStore((s) => s.update)
  const reset = useSettingsStore((s) => s.reset)
  const quality = useUiStore((s) => s.quality)
  const requestCameraReset = useUiStore((s) => s.requestCameraReset)

  return (
    <section
      aria-labelledby="settings-heading"
      className="glass pointer-events-auto flex max-h-full w-72 flex-col gap-3 overflow-y-auto rounded-2xl p-3"
    >
      <h2 id="settings-heading" className="text-xs font-semibold uppercase tracking-[0.16em] text-white/70">
        Visualization
      </h2>
      <Slider setting="particleDensity" label="Particle density" min={0.25} max={1.5} step={0.05} format={pct} />
      <Slider setting="animationIntensity" label="Animation intensity" min={0} max={2} step={0.05} format={pct} />
      <Slider setting="bloomIntensity" label="Bloom (glow)" min={0} max={3} step={0.05} format={times} />
      <Slider setting="cameraSpeed" label="Camera speed" min={0} max={2} step={0.05} format={times} />
      <Slider setting="sensitivity" label="Visual sensitivity" min={0.25} max={3} step={0.05} format={times} />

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

      <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
        <Toggle setting="autoOrbit" label="Automatic camera orbit" />
        <Toggle setting="adaptiveQuality" label="Adapt quality to frame rate" />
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
