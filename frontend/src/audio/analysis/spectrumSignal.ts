import type { SpectrumSource } from '../graph'
import { FftSpectrum, type SpectrumPeak } from './spectrum'

export const WAVE_MS = 32

/** A bounded snapshot of one existing tap. The chart never connects or starts audio nodes. */
export class SpectrumSignal {
  readonly fft: FftSpectrum
  readonly left: Float32Array<ArrayBuffer>
  readonly right: Float32Array<ArrayBuffer> | null
  readonly samples: number
  private readonly bins: Float32Array<ArrayBuffer>
  private readonly rightBins: Float32Array<ArrayBuffer> | null
  peak: SpectrumPeak | null = null
  amplitude = 0

  constructor(readonly source: SpectrumSource, sampleRate: number) {
    const { left, right } = source.tap
    this.fft = new FftSpectrum(sampleRate, left.fftSize, right ? 2 : 1)
    this.bins = new Float32Array(this.fft.bins)
    this.rightBins = right ? new Float32Array(this.fft.bins) : null
    this.left = new Float32Array(left.fftSize)
    this.right = right ? new Float32Array(left.fftSize) : null
    this.samples = Math.min(left.fftSize, Math.round(sampleRate * WAVE_MS / 1000))
  }

  update(dt: number) {
    const { left, right } = this.source.tap
    left.getFloatFrequencyData(this.bins)
    left.getFloatTimeDomainData(this.left)
    if (right && this.right && this.rightBins) {
      right.getFloatFrequencyData(this.rightBins)
      right.getFloatTimeDomainData(this.right)
    }
    this.fft.process(this.bins, this.rightBins, dt)
    this.peak = this.fft.peak()
    // Keep the two waveforms on a common scale. Summing them could erase opposite-phase audio.
    let peak = 0
    for (let i = this.left.length - this.samples; i < this.left.length; i++) {
      peak = Math.max(peak, Math.abs(this.left[i]), Math.abs(this.right?.[i] ?? 0))
    }
    this.amplitude = peak
  }
}

/** Live AI's undelayed input is on a different clock from the returned parts. */
export function spectrumGroup(signals: SpectrumSignal[], selectedId: string) {
  const mix = signals.find((s) => s.source.id === 'all') ?? signals[0]
  const selected = signals.find((s) => s.source.id === selectedId) ?? mix
  if (selected?.source.id === 'input-now') return { mix: selected, selected, parts: [selected] }
  const parts = signals.filter((s) => s.source.id !== 'all' && s.source.id !== 'input-now')
  return { mix, selected, parts }
}
