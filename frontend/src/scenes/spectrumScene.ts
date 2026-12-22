import { Color, OrthographicCamera, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { freqToPosition, SPECTRUM_MIN_HZ, type SpectrumChannels } from '../audio/analysis/spectrum'
import { WAVE_MS, type SpectrumSignal } from '../audio/analysis/spectrumSignal'

export interface SpectrumLayer {
  signal: SpectrumSignal
  color: string
  ink: string
  number: number
  visible: boolean
}

interface SceneOptions {
  channels: SpectrumChannels
  hold: boolean
  inspectHz: number
  labels: boolean
  glow: number
}

interface Point { x: number; y: number }
type Pen = CanvasRenderingContext2D
const BLUE = '#69cdff'
const RED = '#ff8296'
const MIX = '#d4f7ff'
const GOLD = '#ffe272'
const LEFT = '#38bdf8'
const RIGHT = '#f472b6'

/** Choose the higher-contrast digit colour using the theme's linear RGB values. */
export function markerInk(color: string) {
  const { r, g, b } = new Color(color)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000' : '#fff'
}

function line(ctx: Pen, a: Point, b: Point, color: string, width = 1) {
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(b.x, b.y)
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.stroke()
}

function dot(ctx: Pen, p: Point, radius: number, color: string) {
  ctx.beginPath()
  ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
}

function along(a: Point, b: Point, t: number, up = 0): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t - up }
}

function glass(ctx: Pen, a: Point, b: Point, h: number, tint: string, title: string, ticks: [number, string][]) {
  const light = ctx.createLinearGradient(a.x, a.y - h, b.x, b.y)
  light.addColorStop(0, `${tint}54`)
  light.addColorStop(0.42, `${tint}15`)
  light.addColorStop(1, `${tint}38`)
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(a.x, a.y - h)
  ctx.lineTo(b.x, b.y - h)
  ctx.lineTo(b.x, b.y)
  ctx.closePath()
  ctx.fillStyle = '#080e22e0'
  ctx.fill()
  ctx.fillStyle = light
  ctx.fill()
  ctx.strokeStyle = `${tint}aa`
  ctx.lineWidth = 1
  ctx.stroke()
  line(ctx, a, b, tint, 2)
  ctx.font = '11px system-ui'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#ced9ef'
  for (const [t, label] of ticks) {
    const p = along(a, b, t)
    line(ctx, p, along(a, b, t, h), `${tint}33`)
    ctx.fillText(label, p.x, p.y + 12)
  }
  const mid = along(a, b, 0.5)
  ctx.save()
  ctx.translate(mid.x, mid.y + 31)
  ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x))
  ctx.fillStyle = tint
  ctx.font = `bold ${b.x - a.x < 220 ? 11 : 13}px system-ui`
  ctx.fillText(title, 0, 0)
  ctx.restore()
}

/** Keep the extrema in each pixel bucket, in time order, even for very short transients. */
function traceWave(ctx: Pen, s: SpectrumSignal, a: Point, b: Point, height: number, color: string, glow: number, split = false) {
  const samples = s.samples
  const columns = Math.max(1, Math.min(samples, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y))))
  const scale = height / Math.max(s.amplitude, 0.08)
  const x = (b.x - a.x) / (samples - 1)
  const y = (b.y - a.y) / (samples - 1)
  const start = s.left.length - samples
  function draw(data: Float32Array, ink: string, weight: number) {
    ctx.beginPath()
    const add = (i: number) => ctx.lineTo(a.x + x * i, a.y + y * i - data[start + i] * scale)
    for (let i = 0; i < columns; i++) {
      let lo = Math.floor(i * samples / columns)
      let hi = lo
      const end = Math.floor((i + 1) * samples / columns)
      for (let j = lo + 1; j < end; j++) {
        if (data[start + j] < data[start + lo]) lo = j
        if (data[start + j] > data[start + hi]) hi = j
      }
      add(Math.min(lo, hi))
      if (hi !== lo) add(Math.max(lo, hi))
    }
    ctx.strokeStyle = ink
    ctx.lineWidth = weight
    ctx.stroke()
  }
  if (s.right) draw(s.right, split ? RIGHT : `${color}99`, 1)
  draw(s.left, split && s.right ? LEFT : color, 1.5)
  if (glow > 0) {
    // A translucent outer stroke keeps the wave luminous without a blur pass per channel.
    ctx.strokeStyle = `${color}26`
    ctx.lineWidth = 2 + glow * 2
    ctx.stroke()
  }
}

/** Three orthogonal axes, projected into the existing chart canvas. No second WebGL context. */
export class SpectrumScene {
  private readonly camera = new OrthographicCamera(-0.74, 0.74, 0.58, -0.58, 0.1, 100)
  readonly controls: OrbitControls
  private readonly columns = new Float32Array(2048)
  private face: { a: Point; b: Point; height: number } | null = null

  constructor(canvas: HTMLCanvasElement) {
    this.camera.position.set(7, 4.8, 7)
    this.controls = new OrbitControls(this.camera, canvas)
    // Keep vertical swipes available to reach the controls below the chart.
    canvas.style.touchAction = 'pan-y'
    this.controls.target.set(0, 0.23, 0)
    // Keep both glass faces readable and in front of the layers.
    this.controls.minAzimuthAngle = 0.35
    this.controls.maxAzimuthAngle = Math.PI / 2 - 0.35
    this.controls.minPolarAngle = 0.76
    this.controls.maxPolarAngle = 1.35
    this.controls.minZoom = 0.7
    this.controls.maxZoom = 3
    this.controls.update()
    this.controls.saveState()
  }

  get pose() {
    return { azimuth: this.controls.getAzimuthalAngle(), zoom: this.camera.zoom }
  }

  inspect(x: number, y: number) {
    if (!this.face) return null
    const { a, b, height } = this.face
    const t = (x - a.x) / (b.x - a.x)
    const up = along(a, b, t).y - y
    return t >= 0 && t <= 1 && up >= 0 && up <= height ? t : null
  }

  draw(ctx: Pen, width: number, height: number, mix: SpectrumSignal, selected: SpectrumSignal, layers: SpectrumLayer[], o: SceneOptions) {
    this.camera.updateMatrixWorld()
    const w = Math.max(1, width - (width > 450 ? 80 : 54))
    const h = Math.max(1, height - 46)
    const project = (frequency: number, time: number, level: number) => {
      const v = new Vector3(frequency - 0.5, level, 0.5 - time).project(this.camera)
      return { x: width / 2 + w * v.x / 2 + 8, y: 8 + h * (1 - v.y) / 2 }
    }
    const left = project(0, 0, 0)
    const front = project(1, 0, 0)
    const right = project(1, 1, 0)
    const back = project(0, 1, 0)
    const panel = left.y - project(0, 0, 0.34).y
    this.face = { a: left, b: front, height: panel }
    const position = (hz: number) => Math.max(0, Math.min(1, freqToPosition(hz, SPECTRUM_MIN_HZ, mix.fft.topHz)))
    const dbHeight = (db: number) => Math.max(0, Math.min(1, 1 + db / 120)) * panel
    const focused = layers.find((l) => l.visible && l.signal === selected && selected !== mix)
    const floor = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, width * 0.61)
    floor.addColorStop(0, '#161c42')
    floor.addColorStop(1, '#070612')
    ctx.fillStyle = floor
    ctx.fillRect(0, 0, width, height)
    ctx.lineJoin = 'round'
    for (let i = 0; i <= 10; i++) {
      line(ctx, along(left, front, i / 10), along(back, right, i / 10), '#829cff24')
      line(ctx, along(left, back, i / 10), along(front, right, i / 10), '#829cff24')
    }

    const active = layers.flatMap((layer) => {
      const peak = layer.signal.peak
      return layer.visible && peak && peak.db > -120 ? [{ layer, peak }] : []
    })
    active.sort((a, b) => a.peak.hz - b.peak.hz)
    // Give coincident peaks separate lanes. Leaders go to the true, unshifted FFT positions.
    const gap = Math.min(0.125, 0.9 / Math.max(1, active.length))
    const ends: Point[] = []
    let last = -gap
    for (const [i, { layer, peak }] of active.entries()) {
      const f = position(peak.hz)
      const lane = Math.min(0.96 - gap * (active.length - i - 1), Math.max(0.04, last + gap, f))
      last = lane
      const a = project(lane, 0.07, 0.4)
      const b = project(lane, 1, 0.4)
      ends.push(b)
      const color = layer.color
      ctx.globalAlpha = !focused || layer === focused ? 1 : 0.22
      line(ctx, along(left, front, f, dbHeight(peak.db)), a, `${color}aa`)
      line(ctx, a, b, `${color}66`)
      const foot = project(lane, 1, 0)
      const curtain = ctx.createLinearGradient(b.x, b.y, foot.x, foot.y)
      curtain.addColorStop(0, `${color}30`)
      curtain.addColorStop(1, `${color}02`)
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.lineTo(foot.x, foot.y)
      ctx.lineTo(a.x, a.y + (foot.y - b.y))
      ctx.closePath()
      ctx.fillStyle = curtain
      ctx.fill()
      traceWave(ctx, layer.signal, a, b, panel * 0.24, color, active.length <= 10 ? o.glow : 0)
      dot(ctx, a, 3, color)
    }
    if (o.labels && active.length) {
      const room = gap * Math.hypot(right.x - back.x, right.y - back.y)
      const radius = room < 20 ? 7 : 9
      const names = width >= 760 && height >= 300 && active.length <= 7 && this.camera.zoom <= 1.1
      const labelWidth = (width - back.x + 24) / active.length
      for (const [i, { layer }] of active.entries()) {
        if (room < 14 && layer !== focused) continue
        const end = ends[i]
        const b = names ? { x: back.x - 40 + (i + 0.5) * labelWidth, y: Math.max(32, end.y - panel * 0.4) } : end
        ctx.globalAlpha = !focused || layer === focused ? 1 : 0.45
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'center'
        if (names) {
          line(ctx, end, b, `${layer.color}aa`)
          dot(ctx, end, 3, layer.color)
          ctx.font = '600 11px system-ui'
          const text = layer.signal.source.label
          if (ctx.measureText(text).width <= labelWidth - 6) {
            ctx.fillStyle = '#f1f5ff'
            ctx.fillText(text, b.x, b.y - 17)
          }
        }
        dot(ctx, b, radius + 1, '#080d20')
        dot(ctx, b, radius, layer.color)
        ctx.fillStyle = layer.ink
        ctx.font = `bold ${radius + 2}px system-ui`
        ctx.fillText(String(layer.number), b.x, b.y)
      }
    }
    ctx.globalAlpha = 1
    const compact = front.x - left.x < 255
    const ticks = (compact ? [20, 200, 2000] : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000])
      .filter((hz) => hz < mix.fft.topHz * 0.6)
      .map((hz): [number, string] => [position(hz), hz < 1000 ? `${hz}` : `${hz / 1000}k`])
    ticks.push([1, `${mix.fft.topHz / 1000}k`])
    glass(ctx, left, front, panel, BLUE, 'FREQUENCY  /  Hz', ticks)
    ctx.textAlign = 'right'
    for (const db of panel > 105 ? [0, -20, -40, -60, -80, -100, -120] : [0, -60, -120]) {
      const up = dbHeight(db)
      line(ctx, along(left, front, 0, up), along(left, front, 1, up), '#92ceff33')
      ctx.fillText(String(db), left.x - 6, left.y - up)
    }
    ctx.fillStyle = BLUE
    ctx.fillText('dBFS', left.x + 2, left.y - panel - 14)
    const count = Math.max(2, Math.min(this.columns.length, Math.round(front.x - left.x)))
    const curve = (signal: SpectrumSignal, values: Float32Array, ink: string, weight: number) => {
      signal.fft.columns(values, count, this.columns)
      ctx.beginPath()
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count
        ctx.lineTo(left.x + (front.x - left.x) * t, left.y + (front.y - left.y) * t - dbHeight(this.columns[i]))
      }
      ctx.strokeStyle = ink
      ctx.lineWidth = weight
      ctx.stroke()
    }
    for (const { layer: l } of active) {
      if (l.signal !== mix && l !== focused) curve(l.signal, l.signal.fft.db, `${l.color}${focused ? '42' : '96'}`, 1)
    }
    curve(mix, mix.fft.db, focused ? '#cbdfff80' : MIX, 1.5)
    const fft = selected.fft
    if (o.channels === 'split' && fft.rightDb) {
      curve(selected, fft.leftDb, LEFT, 1.6)
      curve(selected, fft.rightDb, RIGHT, 1.6)
    } else if (focused) curve(selected, fft.db, focused.color, 2)
    if (o.hold) curve(selected, fft.holdDb, '#fff9', 0.9)
    for (const { layer, peak } of active) {
      dot(ctx, along(left, front, position(peak.hz), dbHeight(peak.db)), 3, layer.color)
    }
    const ix = position(o.inspectHz)
    ctx.setLineDash([3, 3])
    line(ctx, along(left, front, ix), along(left, front, ix, panel), GOLD)
    ctx.setLineDash([])
    dot(ctx, along(left, front, ix, dbHeight(fft.levelAt(o.inspectHz))), 3, GOLD)

    const start = along(front, right, 0.09)
    glass(ctx, start, right, panel, RED, 'TIME  /  ms', [[0.12, `-${WAVE_MS}`], [0.56, `-${WAVE_MS / 2}`], [1, 'Now']])
    const t0 = along(start, right, 0.12, panel / 2)
    const t1 = along(start, right, 1, panel / 2)
    line(ctx, t0, t1, '#ffb0b788')
    traceWave(ctx, mix, t0, t1, panel * 0.43, '#ff9aa9', o.glow, selected === mix && o.channels === 'split')
  }
}
