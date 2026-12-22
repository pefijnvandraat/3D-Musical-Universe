import type { SpectrumSource } from '../graph'
import { FftSpectrum, type SpectrumPeak } from './spectrum'

/** A bounded snapshot of one existing tap. The chart never connects or starts audio nodes. */
export class SpectrumSignal {
  readonly fft: FftSpectrum
  private readonly bins: Float32Array<ArrayBuffer>
  private readonly rightBins: Float32Array<ArrayBuffer> | null
  peak: SpectrumPeak | null = null

  constructor(readonly source: SpectrumSource, sampleRate: number) {
    const { left, right } = source.tap
    this.fft = new FftSpectrum(sampleRate, left.fftSize, right ? 2 : 1)
    this.bins = new Float32Array(this.fft.bins)
    this.rightBins = right ? new Float32Array(this.fft.bins) : null
  }

  update(dt: number) {
    const { left, right } = this.source.tap
    left.getFloatFrequencyData(this.bins)
    if (right && this.rightBins) right.getFloatFrequencyData(this.rightBins)
    this.fft.process(this.bins, this.rightBins, dt)
    this.peak = this.fft.peak()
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
