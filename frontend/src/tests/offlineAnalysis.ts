import { SpectrumAnalyzer } from '../audio/analysis/fft'
import { FeatureExtractor } from '../audio/analysis/FeatureExtractor'
import { decimateByTwo, detectPitchYin } from '../audio/analysis/yin'
import type { AudioFeatures } from '../audio/types'

export interface FrameSnapshot {
  time: number
  level: number
  low: number
  mid: number
  high: number
  onset: boolean
  pulse: number
  pitchHz: number | null
}

/**
 * Offline equivalent of the live pipeline: feeds a signal through the same
 * FeatureExtractor the browser uses, with an AnalyserNode-compatible FFT,
 * at a fixed frame rate.
 */
export function analyseOffline(
  samples: Float32Array,
  sampleRate: number,
  options: { fps?: number; pitch?: boolean; start?: number; end?: number } = {},
): FrameSnapshot[] {
  const fps = options.fps ?? 60
  const fftSize = 2048
  const analyzer = new SpectrumAnalyzer(fftSize)
  const extractor = new FeatureExtractor(sampleRate, fftSize)
  const freq = new Float32Array(fftSize / 2)
  const time = new Float32Array(fftSize)
  const dt = 1 / fps
  const frames: FrameSnapshot[] = []
  const startT = options.start ?? 0
  const endT = options.end ?? samples.length / sampleRate
  let pitchTimer = 0
  for (let t = startT; t < endT; t += dt) {
    const end = Math.round(t * sampleRate)
    analyzer.analyse(samples, end, freq, time)
    const f: AudioFeatures = extractor.process(freq, time, dt, 1)
    pitchTimer += dt
    if (options.pitch && pitchTimer >= 0.05 && f.level > 0.08) {
      pitchTimer = 0
      const est = detectPitchYin(decimateByTwo(time), sampleRate / 2, { minHz: 40, maxHz: 1500, threshold: 0.15 })
      extractor.applyPitch(est)
    }
    frames.push({
      time: t,
      level: f.level,
      low: f.low,
      mid: f.mid,
      high: f.high,
      onset: f.onset,
      pulse: f.pulse,
      pitchHz: f.pitchHz,
    })
  }
  return frames
}

export function sine(hz: number, seconds: number, sampleRate: number, amp = 0.5): Float32Array {
  const out = new Float32Array(Math.round(seconds * sampleRate))
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / sampleRate)
  return out
}
