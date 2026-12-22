import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'
import { audioEngine } from '../app/controller'
import { registerProbe } from '../app/diagnostics'
import {
  DEFAULT_SPECTRUM_OPTIONS,
  FftSpectrum,
  OCTAVE_BANDS_HZ,
  SPECTRUM_FLOOR_DB,
  SPECTRUM_MIN_HZ,
  formatFrequency,
  formatLevel,
  freqToPosition,
  positionToFreq,
  spectrumTopHz,
  type SpectrumChannels,
} from '../audio/analysis/spectrum'
import type { SpectrumSource } from '../audio/graph'
import { driveAnalysis } from '../scenes/analysisDriver'
import { usePlayerStore } from '../state/playerStore'
import { useStemsStore } from '../state/stemsStore'

const TOP_DB = 0
const BOTTOM_DB = -120
const DB_GRID = [0, -20, -40, -60, -80, -100, -120]
const FREQ_GRID = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]
const SLIDER_STEPS = 1000
const READOUT_MS = 250
const COLORS = { combined: '#67e8f9', left: '#38bdf8', right: '#f472b6', hold: 'rgba(255,255,255,0.55)', grid: 'rgba(255,255,255,0.09)' }

interface Readout {
  peak: { hz: number; db: number } | null
  inspectHz: number
  inspectDb: number
  inspectLeft: number | null
  inspectRight: number | null
  total: number
  bands: number[]
  running: boolean
}

function shortHz(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`
}

function bandName(hz: number): string {
  return hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`
}

function draw(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spectrum: FftSpectrum | null,
  cols: { combined: Float32Array; left: Float32Array; right: Float32Array; hold: Float32Array },
  options: { channels: SpectrumChannels; hold: boolean; inspectHz: number },
  topHz: number,
): void {
  const x0 = 40
  const x1 = width - 10
  const y0 = 10
  const y1 = height - 22
  const w = Math.max(1, Math.min(cols.combined.length, Math.floor(x1 - x0)))
  ctx.fillStyle = '#070512'
  ctx.fillRect(0, 0, width, height)
  ctx.font = '10px system-ui, sans-serif'
  ctx.lineWidth = 1
  const yOf = (db: number) => y0 + ((TOP_DB - Math.min(TOP_DB, Math.max(BOTTOM_DB, db))) / (TOP_DB - BOTTOM_DB)) * (y1 - y0)
  const xOf = (hz: number) => x0 + freqToPosition(hz, SPECTRUM_MIN_HZ, topHz) * (x1 - x0)
  ctx.strokeStyle = COLORS.grid
  ctx.fillStyle = 'rgba(255,255,255,0.6)'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (const db of DB_GRID) {
    const y = Math.round(yOf(db)) + 0.5
    ctx.beginPath()
    ctx.moveTo(x0, y)
    ctx.lineTo(x1, y)
    ctx.stroke()
    ctx.fillText(`${db}`, x0 - 6, y)
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (const hz of FREQ_GRID) {
    if (hz > topHz) continue
    const x = Math.round(xOf(hz)) + 0.5
    ctx.beginPath()
    ctx.moveTo(x, y0)
    ctx.lineTo(x, y1)
    ctx.stroke()
    ctx.fillText(shortHz(hz), x, y1 + 6)
  }
  if (!spectrum) return
  const line = (values: Float32Array, color: string, lineWidth: number, fill: boolean) => {
    ctx.beginPath()
    for (let x = 0; x < w; x++) {
      const y = yOf(values[x])
      if (x === 0) ctx.moveTo(x0 + x, y)
      else ctx.lineTo(x0 + x, y)
    }
    if (fill) {
      ctx.lineTo(x0 + w, y1)
      ctx.lineTo(x0, y1)
      ctx.closePath()
      const gradient = ctx.createLinearGradient(0, y0, 0, y1)
      gradient.addColorStop(0, 'rgba(103,232,249,0.45)')
      gradient.addColorStop(1, 'rgba(129,140,248,0.05)')
      ctx.fillStyle = gradient
      ctx.fill()
    }
    ctx.strokeStyle = color
    ctx.lineWidth = lineWidth
    ctx.stroke()
  }
  if (options.channels === 'split' && spectrum.rightDb) {
    line(spectrum.columns(spectrum.leftDb, w, cols.left, SPECTRUM_MIN_HZ, topHz), COLORS.left, 1.5, false)
    line(spectrum.columns(spectrum.rightDb, w, cols.right, SPECTRUM_MIN_HZ, topHz), COLORS.right, 1.5, false)
  } else {
    line(spectrum.columns(spectrum.db, w, cols.combined, SPECTRUM_MIN_HZ, topHz), COLORS.combined, 1.5, true)
  }
  if (options.hold) line(spectrum.columns(spectrum.holdDb, w, cols.hold, SPECTRUM_MIN_HZ, topHz), COLORS.hold, 1, false)
  const ix = xOf(options.inspectHz)
  ctx.strokeStyle = 'rgba(253,224,71,0.8)'
  ctx.setLineDash([3, 3])
  ctx.beginPath()
  ctx.moveTo(ix, y0)
  ctx.lineTo(ix, y1)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.fillStyle = 'rgb(253,224,71)'
  ctx.beginPath()
  ctx.arc(ix, yOf(spectrum.levelAt(options.inspectHz)), 3, 0, Math.PI * 2)
  ctx.fill()
}

/**
 * The FFT spectrum of the whole signal or of one part, drawn on a 2D canvas.
 * It reads the same pre-mute stereo analysers as the Soundstage, so it is
 * independent of volume, mute and solo, and it never changes the audio.
 */
export function SpectrumView() {
  const stems = useStemsStore((s) => s.stems)
  const track = usePlayerStore((s) => s.track)
  const status = usePlayerStore((s) => s.status)
  const sources = useMemo<SpectrumSource[]>(() => (track ? audioEngine.spectrumSources() : []), [stems, track])
  const [sourceId, setSourceId] = useState('')
  const source = sources.find((s) => s.id === sourceId) ?? sources[0] ?? null
  const stereo = (source?.tap.channels ?? 1) === 2
  const [channels, setChannels] = useState<SpectrumChannels>('combined')
  const [hold, setHold] = useState(true)
  const [inspectStep, setInspectStep] = useState(() => Math.round(freqToPosition(1000, SPECTRUM_MIN_HZ, 22000) * SLIDER_STEPS))
  const [readout, setReadout] = useState<Readout | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const id = useId()
  const sampleRate = source ? audioEngine.context.sampleRate : 44100
  const topHz = spectrumTopHz(sampleRate)
  const inspectHz = positionToFreq(inspectStep / SLIDER_STEPS, SPECTRUM_MIN_HZ, topHz)
  const effectiveChannels: SpectrumChannels = stereo ? channels : 'combined'
  const options = useRef({ channels: effectiveChannels, hold, inspectHz })
  options.current = { channels: effectiveChannels, hold, inspectHz }
  const live = useRef<{ spectrum: FftSpectrum | null; frames: number; drawMs: number; sourceId: string | null }>({
    spectrum: null,
    frames: 0,
    drawMs: 0,
    sourceId: null,
  })

  const tap = source?.tap ?? null
  const sourceKey = source?.id ?? null

  useEffect(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    const ctx = canvas?.getContext('2d') ?? null
    if (!canvas || !wrap || !ctx) return
    const size = { width: 0, height: 0, dpr: 1 }
    const resize = () => {
      const rect = wrap.getBoundingClientRect()
      size.dpr = Math.min(window.devicePixelRatio || 1, 2)
      size.width = Math.max(1, Math.floor(rect.width))
      size.height = Math.max(1, Math.floor(rect.height))
      canvas.width = Math.round(size.width * size.dpr)
      canvas.height = Math.round(size.height * size.dpr)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(wrap)
    const bins = tap ? tap.left.fftSize / 2 : 0
    const spectrum = tap ? new FftSpectrum(audioEngine.context.sampleRate, tap.left.fftSize, tap.right ? 2 : 1) : null
    const leftRaw = new Float32Array(bins)
    const rightRaw = tap?.right ? new Float32Array(bins) : null
    const cols = { combined: new Float32Array(4096), left: new Float32Array(4096), right: new Float32Array(4096), hold: new Float32Array(4096) }
    const bands = new Float32Array(OCTAVE_BANDS_HZ.length)
    const state = live.current
    state.spectrum = spectrum
    state.sourceId = sourceKey
    state.frames = 0
    let last = performance.now()
    let lastReadout = 0
    let raf = 0
    const frame = (now: number) => {
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.5)
      last = now
      driveAnalysis(dt)
      const engineState = audioEngine.getState()
      const running = engineState === 'playing' || engineState === 'live'
      const t0 = performance.now()
      if (spectrum && tap && running) {
        tap.left.getFloatFrequencyData(leftRaw)
        if (rightRaw && tap.right) tap.right.getFloatFrequencyData(rightRaw)
        spectrum.process(leftRaw, rightRaw, dt, DEFAULT_SPECTRUM_OPTIONS)
      }
      const top = spectrum?.topHz ?? 22000
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0)
      draw(ctx, size.width, size.height, spectrum, cols, options.current, top)
      state.drawMs = state.drawMs * 0.9 + (performance.now() - t0) * 0.1
      state.frames++
      if (spectrum && now - lastReadout > READOUT_MS) {
        lastReadout = now
        const o = options.current
        spectrum.bandLevels(OCTAVE_BANDS_HZ, bands)
        setReadout({
          peak: spectrum.peak(),
          inspectHz: o.inspectHz,
          inspectDb: spectrum.levelAt(o.inspectHz),
          inspectLeft: spectrum.rightDb ? spectrum.levelAt(o.inspectHz, 'left') : null,
          inspectRight: spectrum.rightDb ? spectrum.levelAt(o.inspectHz, 'right') : null,
          total: spectrum.totalLevel(),
          bands: Array.from(bands),
          running,
        })
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      state.spectrum = null
      setReadout(null)
    }
  }, [tap, sourceKey])

  useEffect(
    () =>
      registerProbe('spectrum', () => {
        const s = live.current
        const sp = s.spectrum
        const round = (v: number) => Math.round(v * 100) / 100
        return {
          sourceId: s.sourceId,
          sources: sources.map((x) => ({ id: x.id, label: x.label, channels: x.tap.channels })),
          channels: options.current.channels,
          frames: s.frames,
          drawMs: round(s.drawMs),
          sampleRate: sp?.sampleRate ?? null,
          topHz: sp?.topHz ?? null,
          binHz: sp ? round(sp.binHz) : null,
          peak: sp?.peak() ?? null,
          total: sp ? round(sp.totalLevel()) : null,
          left: sp ? round(sp.levelAt(options.current.inspectHz, 'left')) : null,
          right: sp?.rightDb ? round(sp.levelAt(options.current.inspectHz, 'right')) : null,
          inspectHz: round(options.current.inspectHz),
          inspectDb: sp ? round(sp.levelAt(options.current.inspectHz)) : null,
          bands: sp ? Array.from(sp.bandLevels(), round) : [],
        }
      }),
    [sources],
  )

  const silent = !readout || readout.total <= SPECTRUM_FLOOR_DB + 0.5
  const peakText = readout?.peak && !silent ? `${formatFrequency(readout.peak.hz)} at ${formatLevel(readout.peak.db)}` : 'no signal'
  const paused = track !== null && status !== 'playing' && status !== 'live'
  const description = source
    ? `Frequency spectrum of ${source.label}. Loudest: ${peakText}. Total level: ${readout ? formatLevel(readout.total) : 'not measured yet'}.`
    : 'Frequency spectrum. Nothing is loaded.'

  const onPointer = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const pos = (e.clientX - rect.left - 40) / Math.max(1, rect.width - 50)
    if (pos < 0 || pos > 1) return
    setInspectStep(Math.round(pos * SLIDER_STEPS))
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="glass pointer-events-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-2 rounded-2xl p-3"
      data-testid="spectrum-view"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={`${id}-title`} className="text-sm font-semibold">
          Spectrum
        </h2>
        {sources.length > 0 && (
          <label className="flex min-w-0 items-center gap-2 text-xs text-white/75">
            Signal
            <select
              className="min-w-0 rounded-md border border-white/15 bg-black/40 px-2 py-1 text-xs text-white"
              value={source?.id ?? ''}
              onChange={(e) => setSourceId(e.target.value)}
              data-testid="spectrum-source"
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {source && <span className="min-w-0 text-xs text-white/55">{source.note}</span>}
      </div>

      <div ref={wrapRef} className="relative min-h-[140px] flex-1">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full rounded-lg"
          role="img"
          aria-label={description}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          data-testid="spectrum-canvas"
        />
        {!source && (
          <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-white/70">
            Load a song, the demo or a live input to see its spectrum.
          </p>
        )}
        <p className="pointer-events-none absolute right-3 top-2 text-[10px] text-white/50" aria-hidden="true">
          dBFS / Hz
        </p>
      </div>

      {source && (
        <>
          <div className="flex flex-wrap items-end gap-x-4 gap-y-2 text-xs">
            <fieldset className="flex items-center gap-3" disabled={!stereo}>
              <legend className="float-left mr-1 text-white/60">Channels{stereo ? '' : ' (mono signal)'}</legend>
              <label className="flex items-center gap-1">
                <input type="radio" name={`${id}-channels`} checked={effectiveChannels === 'combined'} onChange={() => setChannels('combined')} />
                Combined
              </label>
              <label className="flex items-center gap-1">
                <input type="radio" name={`${id}-channels`} checked={effectiveChannels === 'split'} onChange={() => setChannels('split')} />
                Left and right
              </label>
            </fieldset>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} />
              Peak hold
            </label>
            <label className="flex min-w-[12rem] flex-1 items-center gap-2">
              <span className="whitespace-nowrap">Inspect frequency</span>
              <input
                id={`${id}-inspect`}
                type="range"
                className="min-w-0 flex-1"
                min={0}
                max={SLIDER_STEPS}
                step={1}
                value={inspectStep}
                aria-valuetext={formatFrequency(inspectHz)}
                onChange={(e) => setInspectStep(Number(e.target.value))}
                data-testid="spectrum-inspect"
              />
            </label>
          </div>
          <output htmlFor={`${id}-inspect`} aria-live="off" className="block text-xs text-white/85" data-testid="spectrum-readout">
            <span className="text-amber-200">{formatFrequency(inspectHz)}</span>:{' '}
            {readout ? formatLevel(readout.inspectDb) : 'not measured yet'}
            {readout && readout.inspectLeft !== null && readout.inspectRight !== null && (
              <span className="text-white/60">
                {' '}
                (left {formatLevel(readout.inspectLeft)}, right {formatLevel(readout.inspectRight)})
              </span>
            )}
            <span className="text-white/60"> · Loudest: {peakText}</span>
            <span className="text-white/60"> · Total: {readout ? formatLevel(readout.total) : 'not measured yet'}</span>
            {paused && <span className="text-white/60"> · Paused: showing the last measurement</span>}
          </output>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[28rem] text-center text-[11px] tabular-nums" data-testid="spectrum-bands">
              <caption className="pb-1 text-left text-white/60">
                Octave bands of {source.label}, dBFS (total power in each band)
              </caption>
              <thead>
                <tr>
                  <th scope="row" className="text-left font-normal text-white/60">
                    Band
                  </th>
                  {OCTAVE_BANDS_HZ.map((hz) => (
                    <th key={hz} scope="col" className="font-normal text-white/60">
                      {bandName(hz)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row" className="text-left font-normal text-white/60">
                    Level
                  </th>
                  {OCTAVE_BANDS_HZ.map((hz, i) => {
                    const db = readout?.bands[i] ?? SPECTRUM_FLOOR_DB
                    return <td key={hz}>{db <= SPECTRUM_FLOOR_DB + 0.5 ? '—' : db.toFixed(1)}</td>
                  })}
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-white/50">
            {source.tap.left.fftSize}-point FFT, Blackman window, {(sampleRate / source.tap.left.fftSize).toFixed(1)} Hz per bin, up to{' '}
            {formatFrequency(topHz)}. A full-scale sine wave reads 0 dBFS. Measured before mute, solo and volume, so the
            view never changes what you hear.
          </p>
        </>
      )}
    </section>
  )
}
