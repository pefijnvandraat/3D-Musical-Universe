import { describe, expect, it, vi } from 'vitest'
import {
  LiveCapture,
  LiveInputError,
  audioConstraints,
  describeCaptureError,
  listInputs,
  openStudioFrames,
  type LiveEnvironment,
  type MediaDevicesLike,
} from '../audio/live/LiveCapture'

/** Fake MediaStreamTrack: events, stop() and the settings the browser reports. */
class FakeTrack extends EventTarget {
  readyState: 'live' | 'ended' = 'live'
  stopCount = 0
  constructor(
    readonly label: string,
    private readonly settings: MediaTrackSettings,
  ) {
    super()
  }
  getSettings() {
    return this.settings
  }
  stop() {
    this.stopCount++
    this.readyState = 'ended'
  }
}

class FakeStream {
  constructor(readonly tracks: FakeTrack[]) {}
  getTracks() {
    return this.tracks
  }
  getAudioTracks() {
    return this.tracks
  }
}

function makeStream(label = 'Desk USB', settings: MediaTrackSettings = { channelCount: 2, deviceId: 'desk', sampleRate: 48000 }) {
  const track = new FakeTrack(label, settings)
  return { stream: new FakeStream([track]) as unknown as MediaStream, track }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup(getUserMedia: MediaDevicesLike['getUserMedia'], secure = true) {
  const devices: MediaDevicesLike = { getUserMedia }
  const env: LiveEnvironment = { secure, devices }
  const onEnded = vi.fn()
  const onMuteChange = vi.fn()
  const capture = new LiveCapture(() => env, { onEnded, onMuteChange })
  return { capture, onEnded, onMuteChange, env }
}

describe('LiveCapture', () => {
  it('cancels a stalled multichannel read without switching silently to a downmix', async () => {
    const { stream } = makeStream('Desk', { channelCount: 4 })
    const { capture } = setup(async () => stream)
    const session = await capture.open('', true)
    if (!session) throw new Error('Expected the simulated input')
    const cancel = vi.fn()
    vi.useFakeTimers()
    vi.stubGlobal('AudioData', class {})
    vi.stubGlobal('MediaStreamTrackProcessor', class {
      readable = new ReadableStream({ cancel })
    })
    try {
      const result = expect(openStudioFrames(session)).rejects.toThrow('separate audio channels')
      await vi.runAllTimersAsync()
      await result
      expect(cancel).toHaveBeenCalledOnce()
    } finally {
      capture.close()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('uses audio frame width over device metadata and falls back when the processor only supports video', async () => {
    const { stream } = makeStream('Desk', { channelCount: 6 })
    const { capture } = setup(async () => stream)
    const session = await capture.open('', true)
    if (!session) throw new Error('Expected the simulated input')
    const close = vi.fn()
    const cancel = vi.fn()
    vi.stubGlobal('AudioData', class {})
    try {
      vi.stubGlobal('MediaStreamTrackProcessor', class {
        readable = new ReadableStream({
          start(controller) { controller.enqueue({ numberOfChannels: 4, close }) },
          cancel,
        })
      })
      const frames = await openStudioFrames(session)
      expect(frames?.channels).toBe(4)
      expect(close).toHaveBeenCalledOnce()
      await frames?.reader.cancel()
      expect(cancel).toHaveBeenCalledOnce()
      vi.stubGlobal('MediaStreamTrackProcessor', class {
        constructor() { throw new TypeError('Video tracks only') }
      })
      expect(await openStudioFrames(session)).toBeNull()
    } finally {
      capture.close()
      vi.unstubAllGlobals()
    }
  })

  it('asks for the raw stereo input only when opened', async () => {
    const { stream } = makeStream()
    const getUserMedia = vi.fn(async () => stream)
    const { capture } = setup(getUserMedia)
    expect(getUserMedia).not.toHaveBeenCalled()
    await capture.open('desk')
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        deviceId: { exact: 'desk' },
        channelCount: { ideal: 2 },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    })
    expect(audioConstraints('').audio).not.toHaveProperty('deviceId')
  })

  it('reports the device, its channels and any processing the browser kept on', async () => {
    const { stream } = makeStream('Built-in microphone', { channelCount: 1, deviceId: 'mic', echoCancellation: true, autoGainControl: true })
    const { capture } = setup(async () => stream)
    const session = await capture.open('')
    expect(session).toMatchObject({ label: 'Built-in microphone', channels: 1, deviceId: 'mic' })
    expect(session?.processing).toEqual(['echo cancellation', 'automatic gain'])
    const unknown = setup(async () => makeStream('X', {}).stream)
    expect((await unknown.capture.open(''))?.channels).toBeNull()
  })

  it('refuses insecure pages and browsers without the API before asking for anything', async () => {
    const getUserMedia = vi.fn()
    await expect(setup(getUserMedia, false).capture.open('')).rejects.toMatchObject({ kind: 'insecure' })
    const noApi = new LiveCapture(() => ({ secure: true, devices: undefined }), { onEnded: vi.fn(), onMuteChange: vi.fn() })
    await expect(noApi.open('')).rejects.toMatchObject({ kind: 'unsupported' })
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('turns browser failures into plain messages', async () => {
    const fail = (name: string) => async () => {
      throw new DOMException('x', name)
    }
    await expect(setup(fail('NotAllowedError')).capture.open('')).rejects.toMatchObject({ kind: 'denied' })
    await expect(setup(fail('NotFoundError')).capture.open('')).rejects.toMatchObject({ kind: 'not-found' })
    await expect(setup(fail('OverconstrainedError')).capture.open('gone')).rejects.toMatchObject({ kind: 'device-gone' })
    await expect(setup(fail('NotReadableError')).capture.open('')).rejects.toMatchObject({ kind: 'busy' })
    const denied = describeCaptureError(new DOMException('x', 'NotAllowedError'), false)
    expect(denied).toBeInstanceOf(LiveInputError)
    expect(denied.message).toMatch(/Allow microphone access/)
    expect(describeCaptureError(new Error('?'), false).kind).toBe('unknown')
  })

  it('stops a stream that arrives after Stop or after a newer Start', async () => {
    const first = deferred<MediaStream>()
    const second = deferred<MediaStream>()
    const calls = [first.promise, second.promise]
    const { capture } = setup(() => calls.shift() as Promise<MediaStream>)
    const a = makeStream('A')
    const b = makeStream('B')

    const openA = capture.open('')
    const openB = capture.open('')
    first.resolve(a.stream)
    second.resolve(b.stream)
    expect(await openA).toBeNull()
    expect(a.track.stopCount).toBe(1)
    expect((await openB)?.label).toBe('B')
    expect(b.track.readyState).toBe('live')

    const late = deferred<MediaStream>()
    const c = makeStream('C')
    const lateCapture = setup(() => late.promise).capture
    const openC = lateCapture.open('')
    lateCapture.close()
    late.resolve(c.stream)
    expect(await openC).toBeNull()
    expect(c.track.stopCount).toBe(1)
    expect(lateCapture.session).toBeNull()
  })

  it('releases the previous input when switching, and stops everything on close', async () => {
    const streams = [makeStream('A'), makeStream('B')]
    let i = 0
    const { capture, onEnded } = setup(async () => streams[i++].stream)
    await capture.open('a')
    await capture.open('b')
    expect(streams[0].track.stopCount).toBe(1)
    expect(streams[1].track.readyState).toBe('live')
    capture.close()
    expect(streams[1].track.stopCount).toBe(1)
    expect(capture.session).toBeNull()
    // Listeners are removed, so a late 'ended' is ignored.
    streams[1].track.dispatchEvent(new Event('ended'))
    expect(onEnded).not.toHaveBeenCalled()
    capture.close()
    expect(streams[1].track.stopCount).toBe(1)
  })

  it('reports an unplugged device once and passes on system pauses', async () => {
    const { stream, track } = makeStream()
    const { capture, onEnded, onMuteChange } = setup(async () => stream)
    const session = await capture.open('')
    track.dispatchEvent(new Event('mute'))
    track.dispatchEvent(new Event('unmute'))
    expect(onMuteChange.mock.calls.map((c) => c[1])).toEqual([true, false])
    track.dispatchEvent(new Event('ended'))
    track.dispatchEvent(new Event('ended'))
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(onEnded).toHaveBeenCalledWith(session)
    expect(capture.session).toBeNull()
  })
})

describe('listInputs', () => {
  const info = (kind: MediaDeviceKind, deviceId: string, label = '') => ({ kind, deviceId, label, groupId: '' }) as MediaDeviceInfo

  it('lists audio inputs once each, with neutral names until access is allowed', async () => {
    const hidden = await listInputs({
      enumerateDevices: async () => [info('audioinput', 'a'), info('videoinput', 'v'), info('audioinput', 'b'), info('audioinput', 'a')],
    })
    expect(hidden).toEqual({
      inputs: [
        { id: 'a', label: 'Audio input 1' },
        { id: 'b', label: 'Audio input 2' },
      ],
      labelled: false,
    })
    const named = await listInputs({
      enumerateDevices: async () => [info('audioinput', 'desk', 'Mixing desk (USB)'), info('audiooutput', 'spk', 'Speakers')],
    })
    expect(named).toEqual({ inputs: [{ id: 'desk', label: 'Mixing desk (USB)' }], labelled: true })
  })

  it('returns an empty list when devices cannot be listed', async () => {
    expect(await listInputs(undefined)).toEqual({ inputs: [], labelled: false })
    expect(
      await listInputs({
        enumerateDevices: async () => {
          throw new Error('blocked')
        },
      }),
    ).toEqual({ inputs: [], labelled: false })
  })
})
