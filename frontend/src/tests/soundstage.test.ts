import { describe, expect, it } from 'vitest'
import {
  buildStageBands,
  combineDepthCues,
  correlationFrom,
  hzToStageUnit,
  panFromPower,
  SOUNDSTAGE_FFT_SIZE,
  type SoundstageFeatures,
} from '../audio/analysis/soundstage'
import { generateDemoSong } from '../audio/demo/demoSong'
import { DEMO_PLACEMENT, placeStem, renderDemoStereo } from '../audio/demo/stereoMix'
import { fitStagePose, STAGE_DEPTH, STAGE_HEIGHT, STAGE_WIDTH, type StageView } from '../scenes/soundstage/stageLayout'
import { createRng } from '../utils/random'
import * as THREE from 'three'
import { analyseOffline, analyseStageOffline } from './offlineAnalysis'

const SR = 44100

function pan(mono: Float32Array, position: number): [Float32Array, Float32Array] {
  const a = ((position + 1) * Math.PI) / 4
  const l = new Float32Array(mono.length)
  const r = new Float32Array(mono.length)
  for (let i = 0; i < mono.length; i++) {
    l[i] = mono[i] * Math.cos(a)
    r[i] = mono[i] * Math.sin(a)
  }
  return [l, r]
}

function tone(hz: number, seconds: number, amp = 0.3): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR)
  return out
}

function noise(seconds: number, seed: number, amp = 0.2): Float32Array {
  const rng = createRng(seed)
  const out = new Float32Array(Math.round(seconds * SR))
  for (let i = 0; i < out.length; i++) out[i] = amp * (rng() * 2 - 1)
  return out
}

function add(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i] + b[i]
  return out
}

/** Short decaying notes every `every` seconds; `source` gives the waveform. */
function plucks(seconds: number, every: number, tau: number, source: (i: number) => number): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR))
  const step = Math.round(every * SR)
  for (let i = 0; i < out.length; i++) {
    const t = (i % step) / SR
    out[i] = source(i) * Math.exp(-t / tau) * Math.min(1, t / 0.002)
  }
  return out
}

function harmonicPluck(hz: number) {
  return (i: number) => 0.3 * (Math.sin((2 * Math.PI * hz * i) / SR) + 0.5 * Math.sin((4 * Math.PI * hz * i) / SR) + 0.3 * Math.sin((6 * Math.PI * hz * i) / SR))
}

function bandOf(f: { layout: { count: number; lowHz: Float32Array; highHz: Float32Array } }, hz: number): number {
  for (let b = 0; b < f.layout.count; b++) if (hz >= f.layout.lowHz[b] && hz < f.layout.highHz[b]) return b
  return -1
}

function loudestBand(features: SoundstageFeatures): number {
  let best = 0
  for (let b = 1; b < features.energy.length; b++) if (features.energy[b] > features.energy[best]) best = b
  return best
}

describe('Soundstage frequency bands', () => {
  it('covers 20 Hz up to 22 kHz, or up to Nyquist for lower sample rates', () => {
    for (const [rate, top] of [
      [44100, 22000],
      [48000, 22000],
      [32000, 16000],
    ]) {
      const layout = buildStageBands(rate, SOUNDSTAGE_FFT_SIZE)
      expect(layout.topHz).toBe(top)
      expect(layout.lowHz[0]).toBeCloseTo(20, 6)
      expect(layout.highHz[layout.count - 1]).toBeCloseTo(top, 3)
      for (let b = 0; b < layout.count; b++) {
        expect(layout.lastBin[b]).toBeGreaterThanOrEqual(layout.firstBin[b])
        if (b > 0) {
          expect(layout.lowHz[b]).toBeCloseTo(layout.highHz[b - 1], 6)
          expect(layout.firstBin[b]).toBeGreaterThanOrEqual(layout.lastBin[b - 1])
        }
      }
      expect(layout.lastBin[layout.count - 1]).toBeLessThan(SOUNDSTAGE_FFT_SIZE / 2)
      // Every bin inside the range is counted exactly once in total.
      const share = new Float64Array(SOUNDSTAGE_FFT_SIZE / 2)
      for (let b = 0; b < layout.count; b++) {
        for (let k = layout.firstBin[b]; k <= layout.lastBin[b]; k++) share[k] += layout.weights[layout.weightOffset[b] + k - layout.firstBin[b]]
      }
      const binHz = rate / SOUNDSTAGE_FFT_SIZE
      for (let k = Math.ceil(20 / binHz) + 1; k < Math.floor(top / binHz) - 1; k++) expect(share[k]).toBeCloseTo(1, 5)
    }
  })

  it('maps frequency onto a logarithmic height', () => {
    expect(hzToStageUnit(20, 22000)).toBe(0)
    expect(hzToStageUnit(22000, 22000)).toBeCloseTo(1, 6)
    expect(hzToStageUnit(Math.sqrt(20 * 22000), 22000)).toBeCloseTo(0.5, 6)
    expect(hzToStageUnit(5, 22000)).toBe(0)
  })
})

describe('Soundstage position and width', () => {
  it('inverts the constant-power pan law and treats one-channel sound as a point', () => {
    for (const p of [-1, -0.6, 0, 0.3, 1]) {
      const a = ((p + 1) * Math.PI) / 4
      expect(panFromPower(Math.cos(a) ** 2, Math.sin(a) ** 2)).toBeCloseTo(p, 6)
    }
    expect(correlationFrom(1, 0, 0)).toBe(1)
    expect(correlationFrom(1, 1, 1)).toBe(1)
    expect(correlationFrom(1, 1, 0)).toBe(0)
    expect(correlationFrom(1, 1, -1)).toBe(-1)
  })

  it.each([
    [-1, 'hard left'],
    [-0.5, 'half left'],
    [0, 'centre'],
    [0.5, 'half right'],
  ])('places a tone panned to %d (%s)', (position) => {
    const [l, r] = pan(tone(1000, 2), position)
    const f = analyseStageOffline(l, r, SR).features
    expect(f.centerPan).toBeCloseTo(position, 1)
    expect(Math.abs(f.centerPan - position)).toBeLessThan(0.03)
    expect(f.overallWidth).toBeLessThan(0.02)
    expect(f.evidence).toBe(position === 0 ? 'identical' : 'stereo')
  })

  it('places each frequency in its own band height', () => {
    for (const hz of [40, 100, 1000, 10000, 20000]) {
      const [l, r] = pan(tone(hz, 1.5), 0.2)
      const stage = analyseStageOffline(l, r, SR)
      expect(loudestBand(stage.features), `${hz} Hz`).toBe(bandOf(stage, hz))
      expect(stage.features.centerHz / hz).toBeGreaterThan(0.85)
      expect(stage.features.centerHz / hz).toBeLessThan(1.18)
    }
  })

  it('keeps two sources in different bands at their own positions', () => {
    const [l1, r1] = pan(tone(150, 2), -0.8)
    const [l2, r2] = pan(tone(6000, 2, 0.2), 0.7)
    const stage = analyseStageOffline(add(l1, l2), add(r1, r2), SR)
    const f = stage.features
    expect(f.pan[bandOf(stage, 150)]).toBeCloseTo(-0.8, 1)
    expect(f.pan[bandOf(stage, 6000)]).toBeCloseTo(0.7, 1)
    expect(f.energy[bandOf(stage, 150)]).toBeGreaterThan(0.5)
    expect(f.energy[bandOf(stage, 6000)]).toBeGreaterThan(0.5)
    expect(f.energy[bandOf(stage, 1500)]).toBeLessThan(0.15)
    expect(f.centerPan).toBeGreaterThan(-0.8)
    expect(f.centerPan).toBeLessThan(0.7)
  })

  it('measures width from left/right correlation, not from pan', () => {
    const left = noise(3, 1)
    const unrelated = analyseStageOffline(left, noise(3, 2), SR).features
    expect(unrelated.overallWidth).toBeGreaterThan(0.9)
    expect(unrelated.evidence).toBe('stereo')

    const identical = analyseStageOffline(left, left, SR).features
    expect(identical.overallWidth).toBeLessThan(0.01)
    expect(identical.evidence).toBe('identical')

    const hardLeft = analyseStageOffline(left, new Float32Array(left.length), SR).features
    expect(hardLeft.overallWidth).toBeLessThan(0.01)
    expect(hardLeft.centerPan).toBeLessThan(-0.99)

    const inverted = analyseStageOffline(left, left.map((v) => -v), SR).features
    expect(inverted.phaseWarning).toBe(true)
  })

  it('stays correct when the left and right analysers are read a render quantum apart', () => {
    const left = noise(3, 1)
    const identical = analyseStageOffline(left, left, SR, { rightLag: 128 }).features
    expect(identical.evidence).toBe('identical')
    expect(identical.overallWidth).toBeLessThan(0.02)
    const [l, r] = pan(noise(3, 3), 0.5)
    const panned = analyseStageOffline(l, r, SR, { rightLag: 128 }).features
    expect(panned.evidence).toBe('stereo')
    expect(panned.centerPan).toBeCloseTo(0.5, 1)
    expect(panned.overallWidth).toBeLessThan(0.05)
  })

  it('reports a mono file as such and keeps it in the centre', () => {
    const stage = analyseStageOffline(tone(440, 2), null, SR)
    expect(stage.features.evidence).toBe('mono-file')
    expect(stage.features.centerPan).toBe(0)
    expect(stage.features.cues.diffuse).toBeNull()
    expect(stage.features.cues.buildUp).toBeNull()
  })
})

describe('Soundstage depth estimate', () => {
  const seconds = 8
  const dry = plucks(seconds, 0.5, 0.06, harmonicPluck(330))
  const noiseL = noise(seconds, 11, 1)
  const noiseR = noise(seconds, 12, 1)

  it('places dry notes in front and reverberant notes further back', () => {
    const [dl, dr] = pan(dry, 0.3)
    const front = analyseStageOffline(dl, dr, SR, { kind: 'piano' }).features
    const wet = placeStem(dry, SR, { pan: 0.3, reverb: 0.8, room: 0.85, description: '' })
    const back = analyseStageOffline(wet.left, wet.right, SR, { kind: 'piano' }).features

    expect(front.depthConfidence).toBe('medium')
    expect(back.depthConfidence).toBe('medium')
    expect(front.depth).toBeLessThan(0.2)
    expect(back.depth).toBeGreaterThan(front.depth + 0.3)
    expect(back.cues.diffuse ?? 0).toBeGreaterThan(front.cues.diffuse ?? 1)
    expect(back.cues.buildUp ?? 0).toBeGreaterThan(front.cues.buildUp ?? 1)
    expect(back.cues.decay ?? 0).toBeGreaterThan(front.cues.decay ?? 1)
    // Reverb adds sound on both sides, so the energy-based position moves towards the centre but stays on the right.
    expect(back.centerPan).toBeGreaterThan(0.05)
  })

  it('tells a wide but dry recording apart from reverb', () => {
    const l = plucks(seconds, 0.5, 0.06, (i) => noiseL[i])
    const r = plucks(seconds, 0.5, 0.06, (i) => noiseR[i])
    const f = analyseStageOffline(l, r, SR, { kind: 'guitar' }).features
    expect(f.cues.diffuse ?? 0).toBeGreaterThan(0.8)
    expect(f.cues.buildUp ?? 1).toBeLessThan(0.2)
    expect(f.depth).toBeLessThan(0.6)
  })

  it('gives no estimate without stereo or fade evidence', () => {
    const steady = tone(220, 4)
    const f = analyseStageOffline(steady, steady, SR, { kind: 'vocals' }).features
    expect(f.evidence).toBe('identical')
    expect(f.depthConfidence).toBe('none')
  })

  it('keeps confidence low for mixtures of several instruments and for mono files', () => {
    const wet = placeStem(dry, SR, { pan: 0, reverb: 0.8, room: 0.85, description: '' })
    expect(analyseStageOffline(wet.left, wet.right, SR, { kind: 'other' }).features.depthConfidence).toBe('low')
    expect(analyseStageOffline(wet.left, wet.right, SR, { kind: 'mix' }).features.depthConfidence).toBe('low')
    const mono = analyseStageOffline(dry, null, SR, { kind: 'piano' }).features
    expect(mono.cues.decay).not.toBeNull()
    expect(mono.depthConfidence).toBe('low')
  })

  it('combines only the cues that have evidence', () => {
    expect(combineDepthCues({ diffuse: null, buildUp: null, decay: null })).toBeNull()
    expect(combineDepthCues({ diffuse: 1, buildUp: null, decay: null })).toEqual({ value: 1, count: 1 })
    expect(combineDepthCues({ diffuse: 1, buildUp: 0, decay: null })?.value).toBeCloseTo(0.45 / 0.8, 6)
  })
})

describe('Stereo demo song', () => {
  const song = generateDemoSong({ sampleRate: SR })
  const stereo = renderDemoStereo(song)

  it('places every instrument where the demo says it is', () => {
    const results: Record<string, SoundstageFeatures> = {}
    for (const stem of song.stems) {
      const s = stereo.get(stem.kind)
      if (!s) throw new Error(stem.kind)
      // Full band: 12-20 s, every instrument plays.
      results[stem.kind] = analyseStageOffline(s.left, s.right, SR, { kind: stem.kind, start: 12, end: 20, fps: 30 }).features
    }
    const summary = Object.fromEntries(
      Object.entries(results).map(([k, f]) => [
        k,
        { pan: +f.centerPan.toFixed(2), width: +f.overallWidth.toFixed(2), depth: +f.depth.toFixed(2), conf: f.depthConfidence, ev: f.evidence },
      ]),
    )
    console.log('[demo soundstage]', JSON.stringify(summary))
    expect(results.guitar.centerPan).toBeCloseTo(DEMO_PLACEMENT.guitar.pan, 1)
    expect(results.piano.centerPan).toBeGreaterThan(0.35)
    expect(Math.abs(results.vocals.centerPan)).toBeLessThan(0.05)
    expect(results.drums.evidence).toBe('identical')
    expect(results.bass.evidence).toBe('identical')
    expect(results.strings.overallWidth).toBeGreaterThan(results.vocals.overallWidth + 0.2)
    expect(results.strings.depth).toBeGreaterThan(0.55)
    expect(results.strings.depth).toBeGreaterThan(results.piano.depth)
    expect(results.piano.depth).toBeGreaterThan(results.guitar.depth)
    expect(results.guitar.depth).toBeLessThan(0.25)
    expect(results.vocals.depth).toBeLessThan(0.35)
    // Held bass notes and drum hits in identical channels give no stereo evidence; nothing may claim more than low confidence.
    expect(results.bass.depthConfidence === 'none' || results.bass.depth < 0.5).toBe(true)
    expect(results.drums.depthConfidence).not.toBe('medium')
  }, 30000)

  it('keeps the original mono stems and the section silences of the Universe view', () => {
    for (const stem of song.stems) {
      const s = stereo.get(stem.kind)
      expect(s?.left.length).toBe(stem.samples.length)
    }
    // Strings stop at 20 s; their reverb must have faded before the breakdown checks start (21.3 s).
    const s = stereo.get('strings')
    if (!s) throw new Error('strings')
    const mid = s.left.map((v, i) => (v + s.right[i]) / 2)
    const frames = analyseOffline(mid, SR, { start: 20, end: 23.85 }).filter((f) => f.time >= 21.3)
    expect(Math.max(...frames.map((f) => f.level))).toBeLessThan(0.05)
  }, 30000)
})

describe('Soundstage camera framing', () => {
  /** Screen position (CSS pixels) of every stage corner for a fitted pose. */
  function corners(view: StageView, perspective: 'front' | 'top' | 'side') {
    const pose = fitStagePose(perspective, view)
    const cam = new THREE.PerspectiveCamera(view.fov, view.width / view.height, 0.1, 1000)
    cam.position.set(...pose.position)
    cam.lookAt(new THREE.Vector3(...pose.target))
    cam.updateMatrixWorld()
    const out: { x: number; y: number }[] = []
    for (const x of [-STAGE_WIDTH / 2, STAGE_WIDTH / 2])
      for (const y of [0, STAGE_HEIGHT])
        for (const z of [-STAGE_DEPTH / 2, STAGE_DEPTH / 2]) {
          const v = new THREE.Vector3(x, y, z).project(cam)
          out.push({ x: ((v.x + 1) / 2) * view.width, y: ((1 - v.y) / 2) * view.height })
        }
    return { pose, points: out }
  }

  it('fits the whole stage between the side panels and above the legend, from every angle', () => {
    const free = { left: 312, top: 150, right: 968, bottom: 610 }
    const view: StageView = { width: 1280, height: 800, fov: 50, free, showGrid: true, showDepth: true }
    for (const perspective of ['front', 'top', 'side'] as const) {
      const { points } = corners(view, perspective)
      const xs = points.map((p) => p.x)
      const ys = points.map((p) => p.y)
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(free.left)
      expect(Math.max(...xs)).toBeLessThanOrEqual(free.right)
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(free.top)
      expect(Math.max(...ys)).toBeLessThanOrEqual(free.bottom)
      // Uses the space: the stage fills a good part of the free width or height.
      const fill = Math.max((Math.max(...xs) - Math.min(...xs)) / (free.right - free.left), (Math.max(...ys) - Math.min(...ys)) / (free.bottom - free.top))
      expect(fill).toBeGreaterThan(0.6)
    }
  })

  it('comes closer when the panels are closed', () => {
    const base = { width: 1280, height: 800, fov: 50, showGrid: true, showDepth: true }
    const distance = (free: StageView['free']) => {
      const pose = fitStagePose('front', { ...base, free })
      return new THREE.Vector3(...pose.position).distanceTo(new THREE.Vector3(...pose.target))
    }
    expect(distance({ left: 60, top: 150, right: 1220, bottom: 610 })).toBeLessThan(distance({ left: 312, top: 150, right: 968, bottom: 610 }))
  })
})
