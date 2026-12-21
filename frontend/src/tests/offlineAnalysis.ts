import { SpectrumAnalyzer } from '../audio/analysis/fft'
import { FeatureExtractor } from '../audio/analysis/FeatureExtractor'
import {
  DEFAULT_STAGE_RESPONSE,
  SOUNDSTAGE_FFT_SIZE,
  SOUNDSTAGE_STEP,
  StereoFieldExtractor,
  type SoundstageFeatures,
} from '../audio/analysis/soundstage'
import { decimateByTwo, detectPitchYin } from '../audio/analysis/yin'
import type { AudioFeatures, StemKind } from '../audio/types'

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

export interface StageOfflineOptions {
  fps?: number
  start?: number
  end?: number
  kind?: StemKind
  response?: number
  /**
   * Read the right channel this many samples later than left and side, as
   * separate AnalyserNodes can be read a render quantum (128 samples) apart.
   */
  rightLag?: number
  /** Called after every soundstage step with the live (mutable) features. */
  onStep?: (time: number, features: SoundstageFeatures) => void
}

/**
 * Offline equivalent of the live Soundstage pipeline: left, right and side
 * spectra feed the StereoFieldExtractor, and the main FeatureExtractor runs on
 * the (L+R)/2 downmix for note starts, exactly as the AnalyserNodes do in the
 * browser. Pass `right = null` for a mono file.
 */
export function analyseStageOffline(
  left: Float32Array,
  right: Float32Array | null,
  sampleRate: number,
  options: StageOfflineOptions = {},
): StereoFieldExtractor {
  const fps = options.fps ?? 60
  const dt = 1 / fps
  const stageN = SOUNDSTAGE_FFT_SIZE
  const mainN = 2048
  const stageFft = new SpectrumAnalyzer(stageN)
  const mainFft = new SpectrumAnalyzer(mainN)
  const main = new FeatureExtractor(sampleRate, mainN)
  const stage = new StereoFieldExtractor(sampleRate, stageN, right ? 2 : 1, options.kind ?? 'other')
  const mid = new Float32Array(left.length)
  const side = new Float32Array(left.length)
  for (let i = 0; i < left.length; i++) {
    const r = right ? right[i] : left[i]
    mid[i] = (left[i] + r) / 2
    side[i] = (left[i] - r) / 2
  }
  const mainDb = new Float32Array(mainN / 2)
  const mainTime = new Float32Array(mainN)
  const frame = {
    leftDb: new Float32Array(stageN / 2),
    rightDb: right ? new Float32Array(stageN / 2) : null,
    sideDb: right ? new Float32Array(stageN / 2) : null,
    leftTime: new Float32Array(stageN),
    rightTime: right ? new Float32Array(stageN) : null,
    sideTime: right ? new Float32Array(stageN) : null,
  }
  const startT = options.start ?? 0
  const endT = options.end ?? left.length / sampleRate
  let pending = 0
  for (let t = startT; t < endT; t += dt) {
    const end = Math.round(t * sampleRate)
    mainFft.analyse(mid, end, mainDb, mainTime)
    const f = main.process(mainDb, mainTime, dt, 1)
    pending += dt
    if (pending < SOUNDSTAGE_STEP - 1e-9) continue
    stageFft.analyse(left, end, frame.leftDb, frame.leftTime)
    if (right && frame.rightDb && frame.sideDb && frame.rightTime && frame.sideTime) {
      stageFft.analyse(right, Math.min(right.length, end + (options.rightLag ?? 0)), frame.rightDb, frame.rightTime)
      stageFft.analyse(side, end, frame.sideDb, frame.sideTime)
    }
    stage.process(frame, pending, f, { sensitivity: 1, response: options.response ?? DEFAULT_STAGE_RESPONSE })
    pending = 0
    options.onStep?.(t, stage.features)
  }
  return stage
}
