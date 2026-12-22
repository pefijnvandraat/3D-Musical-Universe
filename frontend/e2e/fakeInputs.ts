import { expect, type Page } from '@playwright/test'
import { probe } from './helpers'

/**
 * A fake navigator.mediaDevices for the live input tests. It replaces the real one before
 * the app loads, so no physical microphone is touched. Each fake device is a test tone,
 * rendered by a separate AudioContext into a real MediaStream, which the app then analyses
 * exactly as it would a microphone, audio interface or mixing desk.
 */

export interface FakeDevice {
  id: string
  label: string
  pan: number
  freq: number
  channels: 1 | 2 | 4
  extraFrequencies?: [number, number]
  /** When set (stereo only), the left channel carries `freq` alone and the right channel this tone alone. */
  rightFreq?: number
}

export interface FakeMicOptions {
  devices?: FakeDevice[]
  mode?: 'grant' | 'deny'
  delayMs?: number
  supported?: boolean
}

export interface LiveInfo {
  status: string
  message: string | null
  errorKind: string | null
  devices: { id: string; label: string }[]
  labelled: boolean
  selectedDeviceId: string
  active: { mode?: string; studioSource?: string | null; deviceId: string; label: string; channels: number | null; processing: string[] } | null
  dialogOpen: boolean
  trackStates: string[]
  levels: { leftDb: number; rightDb: number | null; peakDb: number } | null
  mode?: string
  assignments?: { id: string; label: string; kind: string; left: number; right: number | null }[]
  appliedAssignments?: { id: string; label: string; kind: string; left: number; right: number | null }[] | null
  ai?: {
    phase: string
    message: string
    delaySeconds: number | null
    skippedSeconds: number
    droppedChunks: number
    lateChunks: number
    unsentBlocks: number
    ready: { sources: string[]; sampleRate: number } | null
  } | null
  services?: { ai: boolean; bridge: boolean; aiSent: number }
  channelLevels?: number[] | null
  bridge?: { list: string; devices: { id: string; name: string; channels: number }[]; deviceId: string; message: string | null }
}

export interface StageStem {
  channels: number
  evidence: string
  pan: number
  audibleTime: number
}

export const DESK: FakeDevice = { id: 'desk', label: 'Mixing desk (USB)', pan: -0.8, freq: 440, channels: 2 }
export const MIC: FakeDevice = { id: 'mic', label: 'Built-in microphone', pan: 0, freq: 330, channels: 1 }

export async function installFakeInputs(page: Page, options: FakeMicOptions = {}): Promise<void> {
  await page.addInitScript(
    (opts) => {
      if (!opts.supported) {
        Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
        return
      }
      const md = navigator.mediaDevices
      const devices = opts.devices.map((d) => ({ ...d, present: true }))
      let ctx: AudioContext | null = null
      const tracks: (MediaStreamTrack & { deviceIdForTest?: string })[] = []
      const gains: GainNode[] = []
      const state = {
        mode: opts.mode,
        delayMs: opts.delayMs,
        calls: [] as unknown[],
        enumerations: 0,
        granted: false,
        liveTracks: () => tracks.filter((t) => t.readyState === 'live').length,
        totalTracks: () => tracks.length,
        setLevel: (value: number) => {
          for (const g of gains) g.gain.setValueAtTime(value, ctx ? ctx.currentTime : 0)
        },
        unplug: (id: string) => {
          const device = devices.find((d) => d.id === id)
          if (device) device.present = false
          for (const t of tracks) {
            if (t.deviceIdForTest === id && t.readyState === 'live') {
              t.stop()
              t.dispatchEvent(new Event('ended'))
            }
          }
          md.dispatchEvent(new Event('devicechange'))
        },
      }
      ;(window as unknown as { __fakeMic: typeof state }).__fakeMic = state
      md.enumerateDevices = async () => {
        state.enumerations++
        return devices
          .filter((d) => d.present)
          .map((d) => ({ kind: 'audioinput', deviceId: d.id, groupId: 'g', label: state.granted ? d.label : '' }) as MediaDeviceInfo)
      }
      md.getUserMedia = async (constraints?: MediaStreamConstraints) => {
        state.calls.push(JSON.parse(JSON.stringify(constraints ?? {})))
        if (state.delayMs > 0) await new Promise((r) => setTimeout(r, state.delayMs))
        if (state.mode === 'deny') throw new DOMException('Permission denied', 'NotAllowedError')
        const audio = (constraints?.audio ?? {}) as MediaTrackConstraints
        const wanted = (audio.deviceId as ConstrainDOMStringParameters | undefined)?.exact as string | undefined
        const device = wanted ? devices.find((d) => d.present && d.id === wanted) : devices.find((d) => d.present)
        if (!device) throw new DOMException('No device', wanted ? 'OverconstrainedError' : 'NotFoundError')
        state.granted = true
        ctx ??= new AudioContext()
        const gain = ctx.createGain()
        gain.gain.value = 0.5
        const dest = ctx.createMediaStreamDestination()
        dest.channelCount = device.channels
        dest.channelCountMode = 'explicit'
        if (device.rightFreq) {
          dest.channelInterpretation = 'discrete'
          const merger = ctx.createChannelMerger(device.channels)
          ;[device.freq, device.rightFreq, ...(device.extraFrequencies ?? [])].forEach((f, side) => {
            const o = ctx!.createOscillator()
            o.frequency.value = f
            o.connect(merger, 0, side)
            o.start()
          })
          merger.connect(gain).connect(dest)
        } else {
          const osc = ctx.createOscillator()
          osc.frequency.value = device.freq
          const pan = ctx.createStereoPanner()
          pan.pan.value = device.pan
          osc.connect(pan).connect(gain).connect(dest)
          osc.start()
        }
        const track = dest.stream.getAudioTracks()[0] as MediaStreamTrack & { deviceIdForTest?: string }
        const sampleRate = ctx.sampleRate
        Object.defineProperty(track, 'label', { value: device.label })
        track.getSettings = () => ({
          deviceId: device.id,
          channelCount: device.channels,
          sampleRate,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        })
        track.deviceIdForTest = device.id
        tracks.push(track)
        gains.push(gain)
        return dest.stream
      }
    },
    {
      devices: options.devices ?? [DESK, MIC],
      mode: options.mode ?? 'grant',
      delayMs: options.delayMs ?? 0,
      supported: options.supported ?? true,
    },
  )
}

export const mic = <T,>(page: Page, fn: string): Promise<T> =>
  page.evaluate((f) => {
    const m = (window as unknown as { __fakeMic: Record<string, unknown> }).__fakeMic
    const v = m[f]
    return (typeof v === 'function' ? (v as () => unknown)() : v) as T
  }, fn)

export const live = (page: Page) => probe<LiveInfo>(page, 'live')
export const stageStem = async (page: Page) =>
  (await probe<{ stems: Record<string, StageStem> }>(page, 'soundstage')).stems.live as StageStem | undefined

export async function startLiveFromWelcome(page: Page): Promise<void> {
  await page.getByTestId('welcome-live').click()
  const dialog = page.getByRole('dialog', { name: 'Live input' })
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('live-start').click()
  await expect(page.getByTestId('live-transport')).toBeVisible()
  await expect.poll(async () => (await live(page)).status).toBe('live')
}
