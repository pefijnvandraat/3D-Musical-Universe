import { decimateByTwo, detectPitchYin } from './yin'

export interface PitchRequest {
  id: string
  seq: number
  samples: Float32Array
  sampleRate: number
}

export interface PitchResponse {
  id: string
  seq: number
  hz: number | null
  confidence: number
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<PitchRequest>) => void) | null
  postMessage(message: PitchResponse): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (event) => {
  const { id, seq, samples, sampleRate } = event.data
  const decimated = decimateByTwo(samples)
  const estimate = detectPitchYin(decimated, sampleRate / 2, { minHz: 40, maxHz: 1500, threshold: 0.15 })
  scope.postMessage({ id, seq, hz: estimate.hz, confidence: estimate.confidence })
}
