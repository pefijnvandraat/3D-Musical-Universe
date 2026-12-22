import { expect, test, type Page } from '@playwright/test'
import { engine, features, openApp, probe } from './helpers'

/**
 * Live input tests. A fake navigator.mediaDevices replaces the real one before
 * the app loads, so no physical microphone is touched. Each fake "device" is a
 * test tone, panned left, right or centre, rendered by a separate AudioContext
 * into a real MediaStream, which the app then analyses exactly as it would a
 * microphone, audio interface or mixing desk.
 */

interface FakeDevice {
  id: string
  label: string
  pan: number
  freq: number
  channels: 1 | 2
}

interface FakeMicOptions {
  devices?: FakeDevice[]
  mode?: 'grant' | 'deny'
  delayMs?: number
  supported?: boolean
}

interface LiveInfo {
  status: string
  message: string | null
  errorKind: string | null
  devices: { id: string; label: string }[]
  labelled: boolean
  selectedDeviceId: string
  active: { deviceId: string; label: string; channels: number | null; processing: string[] } | null
  dialogOpen: boolean
  trackStates: string[]
  levels: { leftDb: number; rightDb: number | null; peakDb: number } | null
}

interface StageStem {
  channels: number
  evidence: string
  pan: number
  audibleTime: number
}

const DESK: FakeDevice = { id: 'desk', label: 'Mixing desk (USB)', pan: -0.8, freq: 440, channels: 2 }
const MIC: FakeDevice = { id: 'mic', label: 'Built-in microphone', pan: 0, freq: 330, channels: 1 }

async function installFakeInputs(page: Page, options: FakeMicOptions = {}): Promise<void> {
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
        const osc = ctx.createOscillator()
        osc.frequency.value = device.freq
        const pan = ctx.createStereoPanner()
        pan.pan.value = device.pan
        const gain = ctx.createGain()
        gain.gain.value = 0.5
        const dest = ctx.createMediaStreamDestination()
        dest.channelCount = device.channels
        dest.channelCountMode = 'explicit'
        osc.connect(pan).connect(gain).connect(dest)
        osc.start()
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

const mic = <T,>(page: Page, fn: string): Promise<T> =>
  page.evaluate((f) => {
    const m = (window as unknown as { __fakeMic: Record<string, unknown> }).__fakeMic
    const v = m[f]
    return (typeof v === 'function' ? (v as () => unknown)() : v) as T
  }, fn)

const live = (page: Page) => probe<LiveInfo>(page, 'live')
const stageStem = async (page: Page) =>
  (await probe<{ stems: Record<string, StageStem> }>(page, 'soundstage')).stems.live as StageStem | undefined

async function startLiveFromWelcome(page: Page): Promise<void> {
  await page.getByTestId('welcome-live').click()
  const dialog = page.getByRole('dialog', { name: 'Live input' })
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('live-start').click()
  await expect(page.getByTestId('live-transport')).toBeVisible()
  await expect.poll(async () => (await live(page)).status).toBe('live')
}

test.describe('Live input', () => {
  test('explains everything first, asks only on Start, and analyses the stereo input without playing it', async ({ page }) => {
    await installFakeInputs(page)
    const response = await page.goto('/')
    expect(response?.headers()['permissions-policy']).toContain('microphone=(self)')
    await openApp(page)
    const callCount = () => page.evaluate(() => (window as unknown as { __fakeMic: { calls: unknown[] } }).__fakeMic.calls.length)
    expect(await callCount()).toBe(0)

    await page.getByTestId('welcome-live').click()
    const dialog = page.getByRole('dialog', { name: 'Live input' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('live-explainer')).toContainText('not recorded, saved or uploaded')
    await expect(dialog.getByTestId('live-explainer')).toContainText('not played through your speakers')
    await expect(dialog.getByTestId('live-start')).toBeFocused()
    // Opening the dialog lists inputs without names and does not ask for access.
    expect(await callCount()).toBe(0)
    await expect(dialog.getByTestId('live-device').locator('option')).toHaveText([
      'Default input (chosen by your browser or system)',
      'Audio input 1',
      'Audio input 2',
    ])

    await dialog.getByTestId('live-start').click()
    await expect(page.getByTestId('live-transport')).toBeVisible()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('live-stop')).toBeFocused()
    const calls = await page.evaluate(() => (window as unknown as { __fakeMic: { calls: unknown[] } }).__fakeMic.calls)
    expect(calls).toEqual([
      {
        audio: { channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        video: false,
      },
    ])

    await expect(page.getByTestId('live-detail')).toHaveText('Mixing desk (USB) - stereo (2 channels)')
    await expect(page.getByTestId('live-region')).toContainText('Live input started from Mixing desk (USB)')
    const info = await engine(page)
    expect(info.state).toBe('live')
    expect((info as unknown as { liveInput: unknown }).liveInput).toEqual({ channels: 2, tapChannels: 2, monitored: false })
    await expect(page.getByTestId('play-button')).toHaveCount(0)
    await expect(page.getByTestId('timeline')).toHaveCount(0)
    await expect(page.getByTestId('volume')).toHaveCount(0)
    await expect(page.getByTestId('stem-row-live')).toBeVisible()
    await expect(page.getByTestId('stem-row-live').getByRole('button', { name: /solo|mute/i })).toHaveCount(0)
    await expect(page.getByTestId('live-stem-note')).toBeVisible()

    // The panned tone arrives: louder on the left, and the Universe reacts to it.
    await expect.poll(async () => (await live(page)).levels?.leftDb ?? -160).toBeGreaterThan(-20)
    const levels = (await live(page)).levels!
    expect(levels.leftDb - (levels.rightDb ?? 0)).toBeGreaterThan(8)
    await expect(page.getByTestId('live-levels')).toContainText(/Left -\d+ dB, right -\d+ dB/)
    await expect.poll(async () => (await features(page)).stems.live?.level ?? 0).toBeGreaterThan(0.2)
    await expect.poll(async () => page.getByTestId('live-elapsed').textContent()).not.toBe('0:00')
    // Names are shown once access is allowed.
    expect((await live(page)).labelled).toBe(true)

    // The Space shortcut does not start or pause anything while live.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('Space')
    expect((await engine(page)).state).toBe('live')
  })

  test('the Soundstage places the live input, and switching to a mono input says so', async ({ page }) => {
    await installFakeInputs(page)
    await openApp(page)
    await startLiveFromWelcome(page)
    await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Soundstage', exact: true }).click()
    await expect.poll(async () => (await stageStem(page))?.audibleTime ?? 0).toBeGreaterThan(0.3)
    const stereo = (await stageStem(page))!
    expect(stereo.channels).toBe(2)
    expect(stereo.pan).toBeLessThan(-0.3)
    await expect(page.getByTestId('soundstage-notes')).toContainText('Whole live input, not separated')
    await expect(page.getByTestId('soundstage-panel')).toContainText('With live input, the room and the microphone placement')

    await page.getByTestId('live-settings').click()
    const dialog = page.getByRole('dialog', { name: 'Live input' })
    await expect(dialog.getByTestId('live-device')).toBeFocused()
    await expect(dialog.getByTestId('live-status')).toContainText('Connected: Mixing desk (USB), stereo (2 channels)')
    await expect(dialog.getByTestId('live-switch')).toBeDisabled()
    await dialog.getByTestId('live-device').selectOption({ label: 'Built-in microphone' })
    await dialog.getByTestId('live-switch').click()
    await expect(page.getByTestId('live-detail')).toHaveText('Built-in microphone - mono (1 channel)')
    // The previous input was released when switching.
    expect(await mic<number>(page, 'liveTracks')).toBe(1)
    await expect.poll(async () => (await stageStem(page))?.channels).toBe(1)
    await expect.poll(async () => (await stageStem(page))?.evidence).toBe('mono-file')
    await expect(page.getByTestId('soundstage-notes')).toContainText('Mono input: no left/right information')
    await expect(page.getByTestId('live-levels')).toContainText(/^Level -\d+ dB$/)
  })

  test('a blocked permission explains how to allow it and keeps the current track playing', async ({ page }) => {
    await installFakeInputs(page, { mode: 'deny' })
    await openApp(page)
    await page.getByRole('button', { name: 'Demo signals', exact: true }).click()
    await expect(page.getByTestId('track-title')).toHaveText('Demo signals')
    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await engine(page)).state).toBe('playing')

    await page.getByTestId('live-open').click()
    const dialog = page.getByRole('dialog', { name: 'Live input' })
    await dialog.getByTestId('live-start').click()
    await expect(dialog.getByRole('alert')).toContainText('Allow microphone access for this page')
    expect((await live(page)).errorKind).toBe('denied')
    expect((await engine(page)).state).toBe('playing')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('track-title')).toHaveText('Demo signals')
  })

  test('unplugging the input stops live input, says why and releases it', async ({ page }) => {
    await installFakeInputs(page)
    await openApp(page)
    await startLiveFromWelcome(page)
    await page.evaluate(() => (window as unknown as { __fakeMic: { unplug: (id: string) => void } }).__fakeMic.unplug('desk'))
    await expect(page.getByTestId('toast')).toContainText('may have been unplugged')
    await expect(page.getByTestId('live-region')).toContainText('may have been unplugged')
    await expect(page.getByTestId('welcome')).toBeVisible()
    expect((await engine(page)).state).toBe('empty')
    const info = await live(page)
    expect(info.status).toBe('disconnected')
    expect(info.trackStates).toEqual([])
    expect(await mic<number>(page, 'liveTracks')).toBe(0)
    // The device list follows the change.
    await expect.poll(async () => (await live(page)).devices.map((d) => d.id)).toEqual(['mic'])
  })

  test('repeated starts and stops leave no input open, and the demo or a cancel stops it', async ({ page }) => {
    await installFakeInputs(page)
    await openApp(page)
    for (let i = 0; i < 4; i++) {
      await page.getByTestId(i === 0 ? 'welcome-live' : 'live-open').click()
      await page.getByRole('dialog', { name: 'Live input' }).getByTestId('live-start').click()
      await expect.poll(async () => (await live(page)).status).toBe('live')
      expect(await mic<number>(page, 'liveTracks')).toBe(1)
      await page.getByTestId('live-stop').click()
      await expect(page.getByTestId('live-transport')).toHaveCount(0)
      expect(await mic<number>(page, 'liveTracks')).toBe(0)
      await expect(page.getByTestId('live-open')).toBeFocused()
    }
    expect(await mic<number>(page, 'totalTracks')).toBe(4)
    expect((await engine(page)).state).toBe('empty')

    await page.getByTestId('live-open').click()
    await page.getByRole('dialog', { name: 'Live input' }).getByTestId('live-start').click()
    await expect.poll(async () => (await live(page)).status).toBe('live')
    await page.getByRole('button', { name: 'Demo signals', exact: true }).click()
    await expect(page.getByTestId('track-title')).toHaveText('Demo signals')
    expect(await mic<number>(page, 'liveTracks')).toBe(0)
    expect((await live(page)).status).toBe('stopped')
    await expect(page.locator('[data-testid^="stem-row-"]')).toHaveCount(6)

    // Cancelling while the browser still waits releases the input as soon as it arrives.
    await page.evaluate(() => {
      ;(window as unknown as { __fakeMic: { delayMs: number } }).__fakeMic.delayMs = 600
    })
    await page.getByTestId('live-open').click()
    const dialog = page.getByRole('dialog', { name: 'Live input' })
    await dialog.getByTestId('live-start').click()
    await expect(dialog.getByTestId('live-start')).toHaveText(/Waiting for permission/)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect.poll(async () => mic<number>(page, 'totalTracks')).toBe(6)
    expect(await mic<number>(page, 'liveTracks')).toBe(0)
    expect((await live(page)).status).toBe('stopped')
    expect((await engine(page)).state).toBe('ready')
  })

  test('a browser without live audio support explains why', async ({ page }) => {
    await installFakeInputs(page, { supported: false })
    await openApp(page)
    await page.getByTestId('welcome-live').click()
    const dialog = page.getByRole('dialog', { name: 'Live input' })
    await expect(dialog.getByTestId('live-unsupported')).toContainText('does not support live audio input')
    await expect(dialog.getByTestId('live-start')).toHaveCount(0)
  })

  test('measures the delay from sound to analysis and visuals in this test browser', async ({ page }) => {
    await installFakeInputs(page)
    await openApp(page)
    await startLiveFromWelcome(page)
    await expect.poll(async () => (await features(page)).stems.live?.level ?? 0).toBeGreaterThan(0.2)

    const runs: { analyserMs: number | null; visualMs: number | null }[] = []
    for (let i = 0; i < 3; i++) {
      runs.push(
        await page.evaluate(async () => {
          const w = window as unknown as {
            __fakeMic: { setLevel: (v: number) => void }
            __MU3D__: { read: (n: string) => unknown }
          }
          const peak = () => (w.__MU3D__.read('live') as LiveInfo).levels?.peakDb ?? -160
          const level = () => (w.__MU3D__.read('features') as { stems: Record<string, { level: number }> }).stems.live?.level ?? 0
          const until = async (ok: () => boolean, timeout: number) => {
            const start = performance.now()
            while (!ok()) {
              if (performance.now() - start > timeout) return null
              await new Promise((r) => setTimeout(r, 1))
            }
            return performance.now()
          }
          w.__fakeMic.setLevel(0)
          await until(() => peak() < -80 && level() < 0.05, 10_000)
          const t0 = performance.now()
          w.__fakeMic.setLevel(0.5)
          const analyser = await until(() => peak() > -30, 5000)
          const visual = await until(() => level() > 0.2, 5000)
          return { analyserMs: analyser && analyser - t0, visualMs: visual && visual - t0 }
        }),
      )
    }
    const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
    const analyser = median(runs.map((r) => r.analyserMs ?? Infinity))
    const visual = median(runs.map((r) => r.visualMs ?? Infinity))
    const stageCost = (await probe<{ costMs: Record<string, number> }>(page, 'soundstage')).costMs
    test.info().annotations.push({
      type: 'live-latency',
      description: `sound to level meter ${analyser.toFixed(0)} ms, sound to visual features ${visual.toFixed(0)} ms (median of 3, headless software rendering); runs ${JSON.stringify(runs)}; soundstage cost ${JSON.stringify(stageCost)}`,
    })
    console.log(`[live-latency] analyser ${analyser.toFixed(1)} ms, visual ${visual.toFixed(1)} ms, runs ${JSON.stringify(runs)}`)
    expect(analyser).toBeLessThan(1000)
    expect(visual).toBeLessThan(3000)
  })
})
