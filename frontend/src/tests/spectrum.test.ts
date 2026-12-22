import { describe, expect, it } from 'vitest'
import { SpectrumAnalyzer as AnalyserEmulation } from '../audio/analysis/fft'
import {
  FftSpectrum,
  OCTAVE_BANDS_HZ,
  SPECTRUM_FLOOR_DB,
  formatFrequency,
  formatLevel,
  freqToPosition,
  positionToFreq,
  spectrumTopHz,
} from '../audio/analysis/spectrum'
import { HISTORY_MAX_SECONDS, SLICE_SECONDS, SpectrumHistory, waterfallPlan } from '../audio/analysis/spectrumHistory'

const SR = 44100
const FFT = 8192

function sine(hz: number, amplitude: number, length = FFT, phase = 0): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / SR + phase)
  return out
}

/** dB output exactly as AnalyserNode.getFloatFrequencyData defines it. */
function analyserDb(signal: Float32Array): Float32Array {
  const out = new Float32Array(FFT / 2)
  new AnalyserEmulation(FFT).analyse(signal, signal.length, out)
  return out
}

function noise(rms: number, seed = 7): Float32Array {
  let s = seed
  const out = new Float32Array(FFT)
  const amp = rms * Math.sqrt(3)
  for (let i = 0; i < FFT; i++) {
    s = (s * 1103515245 + 12345) % 2147483648
    out[i] = (s / 2147483648) * 2 * amp - amp
  }
  return out
}

describe('FFT spectrum calibration', () => {
  it.each([
    [1000, 0.5, -6.02],
    [440, 1, 0],
    [97.3, 0.1, -20],
    [12345, 0.01, -40],
  ])('reads a %s Hz sine of amplitude %s at its true level (%s dBFS) and frequency', (hz, amp, expected) => {
    const spec = new FftSpectrum(SR, FFT, 1)
    spec.process(analyserDb(sine(hz, amp)), null, 1 / 60)
    const peak = spec.peak()
    expect(peak).not.toBeNull()
    expect(Math.abs(peak!.hz - hz)).toBeLessThan(spec.binHz * 0.25)
    expect(peak!.db).toBeCloseTo(expected, 1)
    // The per-bin curve can sit up to the Blackman scalloping loss (about 1.1 dB) below the tone level.
    expect(spec.levelAt(hz)).toBeLessThanOrEqual(expected + 0.05)
    expect(spec.levelAt(hz)).toBeGreaterThan(expected - 1.2)
  })

  it('shows digital silence at the floor and calls it silence', () => {
    const spec = new FftSpectrum(SR, FFT, 2)
    const silent = new Float32Array(FFT / 2).fill(-Infinity)
    spec.process(silent, silent, 1 / 60)
    expect(spec.totalLevel()).toBe(SPECTRUM_FLOOR_DB)
    expect(formatLevel(spec.levelAt(1000))).toBe('silence')
    expect(spec.peak()).toBeNull()
  })

  it('keeps the full energy of opposite-phase stereo instead of cancelling it', () => {
    const left = sine(2000, 0.5)
    const right = sine(2000, 0.5, FFT, Math.PI)
    const mono = new Float32Array(FFT).map((_, i) => (left[i] + right[i]) / 2)
    const stereo = new FftSpectrum(SR, FFT, 2)
    stereo.process(analyserDb(left), analyserDb(right), 1 / 60)
    expect(stereo.peak()!.db).toBeCloseTo(-6.02, 1)
    // A mono sum of the same channels is silent.
    const summed = new FftSpectrum(SR, FFT, 1)
    summed.process(analyserDb(mono), null, 1 / 60)
    expect(summed.totalLevel()).toBeLessThan(-100)
  })

  it('averages left and right power: a sound only on the left reads 3 dB lower than on both sides', () => {
    const tone = analyserDb(sine(1000, 0.5))
    const quiet = new Float32Array(FFT / 2).fill(-Infinity)
    const spec = new FftSpectrum(SR, FFT, 2)
    spec.process(tone, quiet, 1 / 60)
    expect(spec.peak()!.db).toBeCloseTo(-6.02 - 3.01, 1)
    expect(spec.levelAt(1000, 'left')).toBeGreaterThan(spec.levelAt(1000, 'right') + 60)
  })

  it('measures broadband noise as its total level (rms + 3 dB, the full-scale-sine convention)', () => {
    const rms = 0.1
    const spec = new FftSpectrum(SR, FFT, 1)
    spec.process(analyserDb(noise(rms)), null, 1 / 60)
    // White noise spreads over 0..Nyquist; 20 Hz..22 kHz keeps almost all of it.
    expect(spec.totalLevel()).toBeCloseTo(20 * Math.log10(rms) + 3.01, 0)
  })

  it('puts a tone in the right octave band of the text table', () => {
    const spec = new FftSpectrum(SR, FFT, 1)
    spec.process(analyserDb(sine(1000, 0.25)), null, 1 / 60)
    const bands = spec.bandLevels()
    const index = OCTAVE_BANDS_HZ.indexOf(1000)
    expect(bands[index]).toBeCloseTo(-12.04, 0)
    for (let b = 0; b < bands.length; b++) if (Math.abs(b - index) > 1) expect(bands[b]).toBeLessThan(-80)
  })

  it('smooths in power and holds peaks, then lets them fall', () => {
    const spec = new FftSpectrum(SR, FFT, 1)
    const loud = analyserDb(sine(1000, 0.5))
    const silent = new Float32Array(FFT / 2).fill(-Infinity)
    spec.process(loud, null, 1 / 60)
    for (let i = 0; i < 30; i++) spec.process(silent, null, 1 / 60, { smoothing: 0.12, holdSeconds: 1.5, fallDbPerSecond: 12 })
    const bin = Math.round(1000 / spec.binHz)
    // 0.5 s is about four time constants: the power falls to about 1.5 % (-18 dB).
    expect(spec.db[bin]).toBeLessThan(-22)
    expect(spec.db[bin]).toBeGreaterThan(-28)
    expect(spec.holdDb[bin]).toBeGreaterThan(-8)
    for (let i = 0; i < 120; i++) spec.process(silent, null, 1 / 60, { smoothing: 0.12, holdSeconds: 1.5, fallDbPerSecond: 12 })
    expect(spec.holdDb[bin]).toBeLessThan(-14)
  })
})

describe('spectrum axis', () => {
  it('uses 20 Hz to 22 kHz, or Nyquist for lower sample rates', () => {
    expect(spectrumTopHz(48000)).toBe(22000)
    expect(spectrumTopHz(44100)).toBe(22000)
    expect(spectrumTopHz(32000)).toBe(16000)
  })

  it('maps frequencies logarithmically in both directions', () => {
    expect(freqToPosition(20, 20, 20000)).toBe(0)
    expect(freqToPosition(20000, 20, 20000)).toBeCloseTo(1, 10)
    expect(freqToPosition(632.46, 20, 20000)).toBeCloseTo(0.5, 3)
    expect(positionToFreq(freqToPosition(1234, 20, 22000), 20, 22000)).toBeCloseTo(1234, 6)
  })

  it('formats frequencies and levels for the readout', () => {
    expect(formatFrequency(440)).toBe('440 Hz')
    expect(formatFrequency(1250)).toBe('1.25 kHz')
    expect(formatFrequency(1000)).toBe('1 kHz')
    expect(formatFrequency(999.6)).toBe('1 kHz')
    expect(formatFrequency(12500)).toBe('12.5 kHz')
    expect(formatLevel(-6.0206)).toBe('-6.0 dBFS')
  })

  it('draws one value per column without gaps at low frequencies', () => {
    const spec = new FftSpectrum(SR, FFT, 1)
    spec.process(analyserDb(sine(1000, 0.5)), null, 1 / 60)
    const cols = spec.columns(spec.db, 400, new Float32Array(400))
    expect(Array.from(cols).every(Number.isFinite)).toBe(true)
    const x = Math.round(freqToPosition(1000, 20, spec.topHz) * 400)
    expect(Math.max(...cols.slice(x - 2, x + 3))).toBeGreaterThan(-8)
  })
})

describe('waterfall history', () => {
  /** Runs `seconds` of playback at a fixed frame rate; each slice records the audio time of the frame that wrote it. */
  function play(history: SpectrumHistory, from: number, seconds: number, fps: number, marker = 0) {
    for (let t = from; t <= from + seconds + 1e-9; t += 1 / fps) history.advance(t, true, marker, (_, out) => out.fill(t))
  }

  it('adds one slice per 50 ms of audio time, whatever the frame rate', () => {
    const fast = new SpectrumHistory(1, 4)
    const slow = new SpectrumHistory(1, 4)
    play(fast, 0, 2, 60)
    play(slow, 0, 2, 12)
    expect(SLICE_SECONDS).toBe(0.05)
    expect(fast.newest).toBe(40)
    expect(slow.newest).toBe(40)
    expect(fast.size).toBe(41)
    expect(slow.size).toBe(41)
    // A 12 fps frame fills the slots since the previous one with its own reading: never older, at most one frame later.
    for (let k = 0; k <= 40; k++) {
      const written = slow.slice(k, 0)[0]
      expect(written).toBeGreaterThanOrEqual(k * SLICE_SECONDS - 1e-9)
      expect(written).toBeLessThan(k * SLICE_SECONDS + 1 / 12 + 1e-9)
    }
  })

  it('stands still while paused, and starts again after a seek, a restart or a jump back', () => {
    const history = new SpectrumHistory(1, 4)
    play(history, 0, 1, 60)
    const size = history.size
    for (let i = 0; i < 30; i++) expect(history.advance(1, false, 0, () => {})).toBe('none')
    expect(history.size).toBe(size)
    expect(history.newest).toBe(20)
    // The paused position can settle a little away from the last drawn frame; that is not a seek.
    expect(history.advance(1.03, false, 0, () => {})).toBe('none')
    expect(history.advance(1.01, false, 0, () => {})).toBe('none')
    expect(history.size).toBe(size)
    // Resuming continues the same timeline.
    play(history, 1.01, 0.5, 60)
    expect(history.size).toBe(31)
    // A seek (the engine's seek counter changes) clears it, also while paused.
    expect(history.advance(8, false, 1, () => {})).toBe('cleared')
    expect(history.size).toBe(0)
    play(history, 8, 1, 60, 1)
    expect(history.newest).toBe(180)
    expect(history.has(159)).toBe(false)
    // Time going back without a seek (play after the end) also starts a new history.
    expect(history.advance(0, true, 1, (_, out) => out.fill(0))).toBe('cleared')
    expect(history.size).toBe(1)
    expect(history.clears).toBe(2)
  })

  it('leaves gaps longer than 0.25 s empty instead of repeating one reading', () => {
    const history = new SpectrumHistory(1, 4)
    history.advance(0, true, 0, (_, out) => out.fill(0))
    history.advance(1, true, 0, (_, out) => out.fill(1))
    expect(history.has(0)).toBe(true)
    expect(Array.from({ length: 14 }, (_, i) => history.has(i + 1))).toEqual(new Array(14).fill(false))
    expect([15, 16, 17, 18, 19, 20].every((k) => history.has(k) && history.slice(k, 0)[0] === 1)).toBe(true)
  })

  it('keeps at most 10 seconds, and keeps short peaks when slices and columns are combined', () => {
    const history = new SpectrumHistory(2, 6)
    play(history, 0, 12, 20)
    expect(history.size).toBe(HISTORY_MAX_SECONDS / SLICE_SECONDS + 1)
    expect(history.has(240 - 201)).toBe(false)
    const peaks = new SpectrumHistory(2, 6)
    const rows = [
      [-90, -90, -10, -90, -90, -90],
      [-90, -90, -90, -90, -90, -30],
    ]
    rows.forEach((row, k) => peaks.advance(k * SLICE_SECONDS, true, 0, (s, out) => out.set(s === 0 ? row : row.map((v) => v - 50))))
    const out = new Float32Array(3)
    expect(peaks.combine(0, 1, 0, out, 3)).toBe(true)
    expect(Array.from(out)).toEqual([-90, -10, -30])
    expect(peaks.combine(0, 1, 1, out, 3)).toBe(true)
    expect(Array.from(out)).toEqual([-140, -60, -80])
    expect(peaks.combine(5, 9, 0, out, 3)).toBe(false)
  })

  it('shows parts only when a source really has them', () => {
    const parts = [
      { id: 'vocals', label: 'Vocals', color: '#22d3ee', visible: true },
      { id: 'bass', label: 'Bass', color: '#2563eb', visible: true },
    ]
    const all = { id: 'all', label: 'All parts together' }
    const mix = { ...all, color: '#e0f2fe' }
    expect(waterfallPlan('loudest', parts, all, mix)).toEqual({ kind: 'loudest', parts })
    expect(waterfallPlan('parts', parts, all, mix)).toEqual({ kind: 'parts', parts })
    expect(waterfallPlan('level', parts, all, mix)).toEqual({ kind: 'level', label: 'All parts together' })
    expect(waterfallPlan('loudest', parts, { id: 'bass', label: 'Bass' }, mix)).toEqual({ kind: 'single', color: '#2563eb', label: 'Bass' })
    // Live Mix, a song without separation, or Live AI's undelayed input: one full mix, never invented instruments.
    const live = { id: 'live', label: 'Live mix', color: '#e0f2fe' }
    for (const colour of ['loudest', 'parts'] as const) {
      expect(waterfallPlan(colour, [], live, live)).toEqual({ kind: 'single', color: '#e0f2fe', label: 'Live mix' })
      expect(waterfallPlan(colour, [parts[0]], live, live)).toEqual({ kind: 'single', color: '#e0f2fe', label: 'Live mix' })
    }
    expect(waterfallPlan('level', [], live, live)).toEqual({ kind: 'level', label: 'Live mix' })
  })
})
