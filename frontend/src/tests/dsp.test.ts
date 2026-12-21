import { describe, expect, it, vi } from 'vitest'
import {
  bandPowerDb,
  buildLogBandEdges,
  computePeak,
  computeRms,
  dbToUnit,
  follow,
  hzToNorm,
  hzToNote,
  linearToDb,
} from '../audio/analysis/dsp'
import { AnalysisEngine } from '../audio/analysis/AnalysisEngine'
import { SpectrumAnalyzer } from '../audio/analysis/fft'
import { OnsetDetector } from '../audio/analysis/OnsetDetector'
import { decimateByTwo, detectPitchYin } from '../audio/analysis/yin'
import { createRng } from '../utils/random'
import { analyseOffline, sine } from './offlineAnalysis'

const SR = 44100

describe('dsp primitives', () => {
  it('computes RMS and peak of a sine', () => {
    const s = sine(440, 0.1, SR, 0.5)
    expect(computeRms(s)).toBeCloseTo(0.5 / Math.SQRT2, 2)
    expect(computePeak(s)).toBeCloseTo(0.5, 2)
  })

  it('maps dB onto a unit range and clamps', () => {
    expect(linearToDb(1)).toBeCloseTo(0)
    expect(linearToDb(0)).toBe(-160)
    expect(dbToUnit(-30, -60, 0)).toBeCloseTo(0.5)
    expect(dbToUnit(-90, -60, 0)).toBe(0)
    expect(dbToUnit(10, -60, 0)).toBe(1)
  })

  it('follows with separate attack and release, independent of frame rate', () => {
    const fast = follow(0, 1, 0.1, 0.05, 1)
    const slow = follow(1, 0, 0.1, 0.05, 1)
    expect(fast).toBeGreaterThan(0.8)
    expect(slow).toBeGreaterThan(0.85)
    let a = 0
    for (let i = 0; i < 10; i++) a = follow(a, 1, 0.01, 0.1, 0.1)
    const b = follow(0, 1, 0.1, 0.1, 0.1)
    expect(a).toBeCloseTo(b, 5)
  })

  it('builds strictly increasing log band edges', () => {
    const edges = buildLogBandEdges(32, SR, 2048)
    for (let i = 1; i < edges.length; i++) expect(edges[i]).toBeGreaterThan(edges[i - 1])
  })

  it('names notes and normalizes pitch logarithmically', () => {
    expect(hzToNote(440).name).toBe('A4')
    expect(hzToNote(261.63).name).toBe('C4')
    expect(hzToNorm(40)).toBe(0)
    expect(hzToNorm(2000)).toBe(1)
    expect(hzToNorm(Math.sqrt(40 * 2000))).toBeCloseTo(0.5, 5)
  })
})

describe('spectrum analyzer (AnalyserNode compatible)', () => {
  it('puts a 100 Hz tone in the low band and a 1 kHz tone in the mid band', () => {
    const analyzer = new SpectrumAnalyzer(2048)
    const out = new Float32Array(1024)
    analyzer.analyse(sine(100, 0.2, SR), 4096, out)
    expect(bandPowerDb(out, SR, 2048, 20, 250)).toBeGreaterThan(bandPowerDb(out, SR, 2048, 250, 2000) + 20)
    analyzer.analyse(sine(1000, 0.2, SR), 4096, out)
    expect(bandPowerDb(out, SR, 2048, 250, 2000)).toBeGreaterThan(bandPowerDb(out, SR, 2048, 20, 250) + 20)
  })
})

describe('YIN pitch estimation', () => {
  it.each([55, 110, 220, 440, 880])('estimates %d Hz within 1%%', (hz) => {
    const est = detectPitchYin(decimateByTwo(sine(hz, 0.05, SR).subarray(0, 2048)), SR / 2)
    expect(est.hz).not.toBeNull()
    expect(Math.abs((est.hz as number) - hz) / hz).toBeLessThan(0.01)
    expect(est.confidence).toBeGreaterThan(0.9)
  })

  it('reports no reliable pitch for noise', () => {
    const rng = createRng(1)
    const noise = new Float32Array(2048).map(() => rng() * 2 - 1)
    const est = detectPitchYin(decimateByTwo(noise), SR / 2)
    expect(est.hz === null || est.confidence < 0.8).toBe(true)
  })

  it('reports nothing for silence', () => {
    expect(detectPitchYin(new Float32Array(1024), SR / 2)).toEqual({ hz: null, confidence: 0 })
  })
})

describe('onset detector', () => {
  it('fires once per flux spike and respects the gate', () => {
    const det = new OnsetDetector()
    let count = 0
    for (let i = 0; i < 300; i++) {
      const flux = i % 30 === 0 && i > 0 ? 0.2 : 0.002
      if (det.process(flux, 1 / 60, true) > 0) count++
    }
    expect(count).toBe(9)
    const gated = new OnsetDetector()
    let gatedCount = 0
    for (let i = 0; i < 300; i++) {
      const flux = i % 30 === 0 && i > 0 ? 0.2 : 0.002
      if (gated.process(flux, 1 / 60, false) > 0) gatedCount++
    }
    expect(gatedCount).toBe(0)
  })
})

describe('feature extractor', () => {
  it('stays silent on silence', () => {
    const frames = analyseOffline(new Float32Array(SR), SR)
    expect(Math.max(...frames.map((f) => f.level))).toBe(0)
    expect(frames.some((f) => f.onset)).toBe(false)
  })

  it('rises for a loud tone and decays smoothly afterwards', () => {
    const s = new Float32Array(SR * 2)
    s.set(sine(220, 1, SR, 0.5))
    const frames = analyseOffline(s, SR, { pitch: true })
    const during = frames.find((f) => Math.abs(f.time - 0.8) < 0.01)
    const justAfter = frames.find((f) => Math.abs(f.time - 1.05) < 0.01)
    const later = frames.find((f) => Math.abs(f.time - 1.8) < 0.01)
    expect(during?.level).toBeGreaterThan(0.7)
    expect(during?.pitchHz).not.toBeNull()
    expect(Math.abs((during?.pitchHz ?? 0) - 220)).toBeLessThan(3)
    expect(justAfter?.level).toBeGreaterThan(0.1)
    expect(later?.level).toBeLessThan(0.05)
  })
})

describe('analysis engine', () => {
  it('keeps pace with the audio when frames are slow', () => {
    const signal = new Float32Array(SR * 3)
    signal.set(sine(220, 1, SR, 0.5))
    const spectrum = new SpectrumAnalyzer(2048)
    const time = new Float32Array(2048)
    let position = 0
    const analyser = {
      fftSize: 2048,
      getFloatFrequencyData: (out: Float32Array) => spectrum.analyse(signal, position, out, time),
      getFloatTimeDomainData: (out: Float32Array) => out.set(time),
    } as unknown as AnalyserNode
    const engine = new AnalysisEngine()
    engine.attach([{ id: 'drums', kind: 'drums', analyser }], SR)

    for (let t = 1 / 60; t <= 1; t += 1 / 60) {
      position = Math.round(t * SR)
      engine.update(1 / 60, 1)
    }
    expect(engine.getFeatures('drums')?.level).toBeGreaterThan(0.7)

    // 1.8 s of silence drawn at about 2 frames per second.
    for (const t of [1.6, 2.2, 2.8]) {
      position = Math.round(t * SR)
      engine.update(0.6, 1)
    }
    expect(engine.getFeatures('drums')?.level).toBeLessThan(0.05)
  })

  it('shares Soundstage work across fast frames without losing elapsed time', () => {
    let clock = 0
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      const wave = sine(440, 0.1, SR, 0.5)
      const reads = new Map<string, number>()
      const fake = (stageId: string | null) =>
        ({
          fftSize: 2048,
          getFloatFrequencyData: (out: Float32Array) => {
            out.fill(-40)
            if (stageId) {
              reads.set(stageId, (reads.get(stageId) ?? 0) + 1)
              clock += 2
            }
          },
          getFloatTimeDomainData: (out: Float32Array) => out.set(wave.subarray(0, out.length)),
        }) as unknown as AnalyserNode
      const ids = ['a', 'b', 'c', 'd', 'e', 'f']
      const engine = new AnalysisEngine()
      engine.attach(
        ids.map((id) => ({
          id,
          kind: 'other' as const,
          analyser: fake(null),
          stage: { channels: 1, left: fake(id), right: null, side: null, input: {} as AudioNode, nodes: [] },
        })),
        SR,
      )
      engine.stageActive = true
      engine.stagePlaying = true

      // One second at 60 fps, where each stem's reads take 2 ms of a 3 ms budget.
      for (let i = 0; i < 60; i++) {
        clock += 16
        engine.update(1 / 60, 1)
      }
      expect(engine.stageCost.stemsPerFrame).toBeLessThan(ids.length)
      for (const id of ids) {
        expect(reads.get(id)).toBeGreaterThan(5)
        expect(engine.getStage(id)?.audibleTime).toBeGreaterThan(0.9)
        expect(engine.getStage(id)?.audibleTime).toBeLessThanOrEqual(1 + 1e-9)
      }

      // Slow frames get a larger budget, so every stem updates in every frame.
      reads.clear()
      for (let i = 0; i < 4; i++) {
        clock += 250
        engine.update(0.25, 1)
      }
      for (const id of ids) expect(reads.get(id)).toBe(4)
    } finally {
      spy.mockRestore()
    }
  })
})
