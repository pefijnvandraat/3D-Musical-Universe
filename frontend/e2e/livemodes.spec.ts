import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { engine, features, openApp, probe } from './helpers'
import { DESK, MIC, installFakeInputs, live, mic, type FakeDevice } from './fakeInputs'

/**
 * Live Mix, Live AI and Live Studio. Browser input comes from the fake
 * navigator.mediaDevices (no physical microphone). The local service is
 * replaced by deterministic mocks of its WebSocket protocol, so these tests
 * check the page: capture, streaming, synchronised playout of the parts,
 * channel mapping, fallbacks and cleanup. The real service has its own tests
 * (backend/tests/test_live.py), including one with the real Open-Unmix HQ model.
 */

interface SpectrumInfo {
  sourceId: string | null
  mixId: string | null
  layers: { id: string; peak: { hz: number } | null }[]
  sources: { id: string; label: string; channels: number }[]
  peak: { hz: number; db: number } | null
  binHz: number | null
  history: { slices: number; newest: number | null }
  waterfall: { plan: 'loudest' | 'parts' | 'single' | 'level' | null; inspectOwner: string | null } | null
}

const spectrum = (page: Page) => probe<SpectrumInfo>(page, 'spectrum')

/** Left channel 220 Hz, right channel 880 Hz: two genuinely separate inputs. */
const TWO_CHANNELS: FakeDevice = { id: 'duo', label: 'Two-channel interface', pan: 0, freq: 220, rightFreq: 880, channels: 2 }

function health(overrides: { liveAi?: Record<string, unknown>; bridge?: Record<string, unknown> } = {}) {
  return {
    status: 'ok',
    device: 'cpu',
    device_name: 'Test CPU',
    demucs_available: true,
    ffmpeg_available: true,
    models: [{ id: 'htdemucs', label: 'Four stems (faster)', stems: ['vocals', 'drums', 'bass', 'other'], description: 'Test model' }],
    default_model: 'htdemucs',
    max_upload_mb: 200,
    supported_extensions: ['wav', 'mp3'],
    live_ai: { available: true, model: 'umxhq', model_label: 'Open-Unmix HQ', reason: null, ...overrides.liveAi },
    bridge: { available: true, reason: null, simulated: true, asio: false, host_apis: ['Test'], ...overrides.bridge },
  }
}

async function mockHealth(page: Page, body = health()): Promise<void> {
  await page.route('**/api/health', (route) => route.fulfill({ json: body }))
}

function viewButton(page: Page, name: 'Universe' | 'Soundstage' | 'Spectrum') {
  return page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true })
}

async function openDialog(page: Page) {
  await page.getByTestId('welcome-live').click()
  const dialog = page.getByRole('dialog', { name: 'Live input' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function expectPeakNear(page: Page, sourceId: string, hz: number): Promise<void> {
  await page.getByTestId('spectrum-source').selectOption(sourceId)
  await expect.poll(async () => (await spectrum(page)).sourceId).toBe(sourceId)
  await expect
    .poll(async () => {
      const info = await spectrum(page)
      return info.peak && info.peak.db > -40 ? Math.abs(info.peak.hz - hz) : 1e6
    }, { timeout: 10_000, message: `${sourceId} peaks near ${hz} Hz` })
    .toBeLessThan(12)
}

// Live AI mock ------------------------------------------------------------------------

interface AiMockOptions {
  delaySeconds?: number
  /** Sends an error after this many results. */
  failAfter?: number
}

interface AiMockState {
  connections: number
  blocks: number
  results: number
  stops: number
  closed: number
  sampleRate: number
  firstStart: number | null
}

/** Same sources as UMX-HQ. The mock "separates" by scaling the input, so each part's level is known. */
const AI_SOURCES = ['drums', 'bass', 'other', 'vocals']
const AI_SHARE: Record<string, number> = { drums: 0, bass: 0.5, other: 0, vocals: 1 }

function encodeResult(seq: number, startSeconds: number, groups: [Float32Array, Float32Array][]): Buffer {
  const frames = groups[0][0].length
  const out = Buffer.alloc(32 + groups.length * 2 * frames * 4)
  out.write('MU3S', 0, 'latin1')
  out.writeUInt32LE(frames, 4)
  out.writeUInt32LE(groups.length, 8)
  out.writeUInt32LE(seq, 12)
  out.writeDoubleLE(startSeconds, 16)
  out.writeDoubleLE(0, 24)
  groups.forEach(([l, r], g) => {
    const base = 32 + g * 2 * frames * 4
    for (let i = 0; i < frames; i++) {
      out.writeFloatLE(l[i], base + i * 4)
      out.writeFloatLE(r[i], base + (frames + i) * 4)
    }
  })
  return out
}

async function mockLiveAi(page: Page, options: AiMockOptions = {}): Promise<AiMockState> {
  const state: AiMockState = { connections: 0, blocks: 0, results: 0, stops: 0, closed: 0, sampleRate: 0, firstStart: null }
  await page.routeWebSocket('**/api/live/separate', (ws: WebSocketRoute) => {
    state.connections++
    let seq = 0
    ws.onMessage((message) => {
      if (typeof message === 'string') {
        const m = JSON.parse(message) as { type: string; sampleRate?: number }
        if (m.type === 'start') {
          state.sampleRate = m.sampleRate ?? 48000
          ws.send(JSON.stringify({ type: 'status', message: 'Loading the AI model' }))
          ws.send(
            JSON.stringify({
              type: 'ready',
              model: 'umxhq',
              modelLabel: 'Test separator',
              sources: AI_SOURCES,
              sampleRate: state.sampleRate,
              windowSeconds: 2,
              hopSeconds: 0.5,
              marginSeconds: 0.25,
              forwardSeconds: 0.05,
              delaySeconds: options.delaySeconds ?? 1,
              device: 'cpu',
              deviceName: 'Test CPU',
            }),
          )
        } else if (m.type === 'stop') state.stops++
        return
      }
      const buf = message
      if (buf.toString('latin1', 0, 4) !== 'MU3A') return
      const frames = buf.readUInt32LE(4)
      const startFrame = buf.readDoubleLE(8)
      state.blocks++
      state.firstStart ??= startFrame
      const left = new Float32Array(frames)
      const right = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        left[i] = buf.readFloatLE(16 + i * 8)
        right[i] = buf.readFloatLE(20 + i * 8)
      }
      const groups: [Float32Array, Float32Array][] = [[left, right]]
      for (const name of AI_SOURCES) groups.push([left.map((v) => v * AI_SHARE[name]), right.map((v) => v * AI_SHARE[name])])
      seq++
      ws.send(encodeResult(seq, (startFrame - state.firstStart) / state.sampleRate, groups))
      state.results++
      if (seq % 10 === 0)
        ws.send(JSON.stringify({ type: 'stats', seq, forwardSeconds: 0.05, skippedSeconds: 0, filledSeconds: 0, droppedChunks: 0 }))
      if (options.failAfter && seq === options.failAfter)
        ws.send(JSON.stringify({ type: 'error', message: 'The test separator stopped.' }))
    })
    ws.onClose(() => {
      state.closed++
    })
  })
  return state
}

// Audio bridge mock ---------------------------------------------------------------------

const BRIDGE_DEVICE = {
  id: 'test:8',
  name: 'Test interface',
  hostApi: 'Test',
  channels: 8,
  sampleRate: 48000,
  simulated: true,
  channelNames: ['Kick', 'Snare', 'Bass DI', 'Guitar', 'Vox', 'Spare', 'Keys L', 'Keys R'],
}
/** One tone per channel; channel 6 ("Spare") is silent. */
const BRIDGE_TONES = [60, 200, 110, 330, 440, 0, 523, 659]

interface BridgeMockState {
  connections: number
  stops: number
  closed: number
  blocks: number
  start: Record<string, unknown> | null
  fail: () => void
}

async function mockBridge(page: Page): Promise<BridgeMockState> {
  await page.route('**/api/bridge/devices', (route) => route.fulfill({ json: { devices: [BRIDGE_DEVICE] } }))
  const state: BridgeMockState = { connections: 0, stops: 0, closed: 0, blocks: 0, start: null, fail: () => undefined }
  await page.routeWebSocket('**/api/bridge/stream', (ws) => {
    state.connections++
    let timer: ReturnType<typeof setInterval> | null = null
    let frame = 0
    let seq = 0
    const end = () => {
      if (timer) clearInterval(timer)
      timer = null
    }
    state.fail = () => {
      end()
      ws.send(JSON.stringify({ type: 'error', message: 'The audio interface stopped sending sound. It may have been unplugged.' }))
    }
    ws.onMessage((message) => {
      if (typeof message !== 'string') return
      const m = JSON.parse(message) as { type: string; sampleRate?: number }
      if (m.type === 'stop') {
        state.stops++
        end()
        return
      }
      if (m.type !== 'start') return
      state.start = m
      const rate = m.sampleRate ?? 48000
      ws.send(JSON.stringify({ type: 'ready', device: BRIDGE_DEVICE, channels: 8, sampleRate: rate, deviceSampleRate: 48000 }))
      const frames = Math.round(rate * 0.05)
      timer = setInterval(() => {
        const out = Buffer.alloc(16 + 8 * frames * 4)
        out.write('MU3B', 0, 'latin1')
        out.writeUInt32LE(8, 4)
        out.writeUInt32LE(frames, 8)
        out.writeUInt32LE(++seq, 12)
        for (let i = 0; i < frames; i++)
          for (let c = 0; c < 8; c++) {
            const hz = BRIDGE_TONES[c]
            out.writeFloatLE(hz ? 0.3 * Math.sin((2 * Math.PI * hz * (frame + i)) / rate) : 0, 16 + (i * 8 + c) * 4)
          }
        frame += frames
        state.blocks++
        ws.send(out)
      }, 50)
    })
    ws.onClose(() => {
      state.closed++
      end()
    })
  })
  return state
}

// Tests ---------------------------------------------------------------------------------

test.describe('Live modes', () => {
  test('Live Mix shows the whole input in the Spectrum, with the louder side on the left', async ({ page }) => {
    await installFakeInputs(page)
    await mockHealth(page)
    await openApp(page)
    const dialog = await openDialog(page)
    await expect(dialog.getByTestId('live-mode-mix')).toBeChecked()
    await dialog.getByTestId('live-start').click()
    await expect.poll(async () => (await live(page)).status).toBe('live')
    await expect(page.getByTestId('track-title')).toHaveText('Live Mix')
    await viewButton(page, 'Spectrum').click()
    const info = await spectrum(page)
    expect(info.sources.map((s) => s.id)).toEqual(['live'])
    expect(info.layers.map((l) => l.id)).toEqual(['live'])
    await expect(page.getByTestId('spectrum-layers')).toContainText('Live mix')
    await expectPeakNear(page, 'live', DESK.freq)
    // A whole mix is one colour: no instruments are invented. Slices follow the live clock.
    expect((await spectrum(page)).waterfall?.plan).toBe('single')
    await expect(page.getByTestId('spectrum-colour-note')).toContainText('Live mix: this source has no separate parts')
    await expect.poll(async () => (await spectrum(page)).history.slices).toBeGreaterThan(10)
    expect((await spectrum(page)).history.newest!).toBeLessThanOrEqual((await engine(page)).currentTime + 0.05)
    await page.getByRole('radio', { name: 'Left and right' }).check()
    await expect
      .poll(async () => {
        const s = await probe<{ left: number | null; right: number | null }>(page, 'spectrum')
        return (s.left ?? -200) - (s.right ?? -200)
      })
      .toBeGreaterThan(-1)
  })

  test('Live Studio in the browser maps each channel to the instrument you name, and remaps while running', async ({ page }) => {
    await installFakeInputs(page, { devices: [TWO_CHANNELS] })
    await mockHealth(page)
    await openApp(page)
    const dialog = await openDialog(page)
    await dialog.getByTestId('live-mode-studio').check()
    await expect(dialog.getByTestId('studio-source-browser')).toBeChecked()
    await expect(dialog.getByTestId('studio-mapping')).toContainText('Start to detect the channels')
    await dialog.getByLabel('Instrument 1 name').fill('Bass DI')
    await dialog.getByLabel('Instrument 1 shown as').selectOption('bass')
    await dialog.getByLabel('Instrument 2 name').fill('Lead vocal')
    await dialog.getByLabel('Instrument 2 shown as').selectOption('vocals')
    expect(await page.evaluate(() => (window as unknown as { __fakeMic: { calls: unknown[] } }).__fakeMic.calls.length)).toBe(0)
    await dialog.getByTestId('live-start').click()
    await expect.poll(async () => (await live(page)).status).toBe('live')
    await expect(page.getByTestId('track-title')).toHaveText('Live Studio')
    await expect(page.getByTestId('stem-row-p1')).toContainText('Bass DI')
    await expect(page.getByTestId('stem-row-p2')).toContainText('Lead vocal')
    await expect(page.getByTestId('live-stem-note')).toContainText('Each part is an input channel you named')
    await expect.poll(async () => ((await live(page)).channelLevels ?? []).length).toBe(2)
    await expect.poll(async () => Math.min(...((await live(page)).channelLevels ?? [-200]))).toBeGreaterThan(-20)

    await viewButton(page, 'Spectrum').click()
    expect((await spectrum(page)).sources.map((s) => s.id)).toEqual(['all', 'p1', 'p2'])
    await expectPeakNear(page, 'p1', 220)
    await expectPeakNear(page, 'p2', 880)
    await expect.poll(async () => (await features(page)).stems.p1?.level ?? 0).toBeGreaterThan(0.1)

    // Point "Bass DI" at input 2 and apply without restarting the input.
    await page.getByTestId('live-settings').click()
    await expect(dialog.getByTestId('studio-apply')).toBeDisabled()
    await dialog.getByLabel('Instrument 1 input').selectOption('1')
    await dialog.getByTestId('studio-apply').click()
    await expect(dialog.getByTestId('studio-apply-result')).toHaveText('Mapping applied to the running input.')
    expect((await live(page)).appliedAssignments?.[0]).toMatchObject({ label: 'Bass DI', left: 1, right: null })
    expect(await mic<number>(page, 'totalTracks')).toBe(1)
    await page.keyboard.press('Escape')
    await expectPeakNear(page, 'p1', 880)

    // Stop releases the input.
    await page.getByTestId('live-stop').click()
    await expect(page.getByTestId('live-transport')).toHaveCount(0)
    expect(await mic<number>(page, 'liveTracks')).toBe(0)
  })

  test('Live Studio reads four distinct browser channels, retains a remap on restart and switches to mono', async ({ page }) => {
    const quad: FakeDevice = { ...TWO_CHANNELS, id: 'quad', label: 'Simulated four-channel desk', channels: 4, extraFrequencies: [440, 660] }
    await installFakeInputs(page, { devices: [quad, MIC] })
    await mockHealth(page)
    await openApp(page)
    const dialog = await openDialog(page)
    await dialog.getByTestId('live-mode-studio').check()
    await dialog.getByLabel('Instrument 1 name').fill('Lead')
    await dialog.getByTestId('live-start').press('Enter')
    await expect(page.getByTestId('live-detail')).toHaveText(`${quad.label} - 4 channels`)
    expect(await mic(page, 'calls')).toMatchObject([{ audio: { channelCount: { ideal: 32 } } }])
    await viewButton(page, 'Spectrum').click()
    await expect.poll(async () => (await live(page)).channelLevels?.length).toBe(4)
    for (const [i, hz] of [220, 880, 440, 660].entries()) await expectPeakNear(page, `p${i + 1}`, hz)
    await expect.poll(async () => (await spectrum(page)).layers.map((l) => Math.round(l.peak?.hz ?? 0))).toEqual([220, 880, 440, 660])
    // Separate channels are genuine parts, so the waterfall of all of them shows which one is loudest.
    await page.getByTestId('spectrum-source').selectOption({ index: 0 })
    await expect.poll(async () => (await spectrum(page)).waterfall?.plan).toBe('loudest')
    await page.getByTestId('live-settings').click()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await expect(dialog.getByLabel('Instrument 1 name')).toHaveValue('Lead')
    await dialog.getByLabel('Instrument 1 input').selectOption('3')
    await dialog.getByTestId('studio-apply').press('Enter')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1280, height: 800 })
    await expectPeakNear(page, 'p1', 660)
    await page.getByTestId('live-stop').click()
    expect(await mic(page, 'liveTracks')).toBe(0)
    await openDialog(page)
    await expect(dialog.getByLabel('Instrument 1 input')).toHaveValue('3')
    await dialog.getByTestId('live-start').click()
    await expectPeakNear(page, 'p1', 660)
    await page.getByTestId('live-settings').click()
    await dialog.getByTestId('live-device').selectOption(MIC.id)
    await expect(dialog.getByTestId('studio-apply')).toHaveCount(0)
    await dialog.getByTestId('live-switch').click()
    await expect.poll(async () => (await live(page)).active?.channels).toBe(1)
    expect((await live(page)).appliedAssignments).toHaveLength(1)
    await expectPeakNear(page, 'p1', MIC.freq)
    await page.getByTestId('live-stop').click()
    expect(await mic(page, 'liveTracks')).toBe(0)
  })

  test('Live Studio through the local audio bridge shows every channel of an 8-channel interface', async ({ page }) => {
    await installFakeInputs(page)
    await mockHealth(page)
    const bridge = await mockBridge(page)
    await openApp(page)
    const dialog = await openDialog(page)
    await dialog.getByTestId('live-mode-studio').check()
    await dialog.getByTestId('studio-source-bridge').check()
    await expect(dialog.getByTestId('live-bridge-device')).toHaveValue(BRIDGE_DEVICE.id)
    await expect(dialog.getByTestId('live-explainer')).toContainText('The browser does not ask')
    // Channel names become instruments; "Keys L" and "Keys R" become one stereo part.
    await expect(dialog.getByTestId('studio-row-7')).toHaveCount(1)
    await expect(dialog.getByTestId('studio-row-8')).toHaveCount(0)
    await expect(dialog.getByLabel('Instrument 3 shown as')).toHaveValue('bass')
    await expect(dialog.getByLabel('Instrument 7 stereo pair with')).toHaveValue('7')
    await dialog.getByTestId('live-start').click()
    await expect.poll(async () => (await live(page)).status).toBe('live')
    expect(bridge.start).toMatchObject({ type: 'start', device: BRIDGE_DEVICE.id, channels: 8 })
    expect((await live(page)).active).toMatchObject({ mode: 'studio', studioSource: 'bridge', channels: 8 })
    await expect(page.getByTestId('live-detail')).toHaveText('Test interface - 8 channels through the audio bridge')
    await expect(page.locator('[data-testid^="stem-row-"]')).toHaveCount(7)
    // No browser permission is involved.
    expect(await page.evaluate(() => (window as unknown as { __fakeMic: { calls: unknown[] } }).__fakeMic.calls.length)).toBe(0)

    await expect.poll(async () => ((await live(page)).channelLevels ?? []).length).toBe(8)
    await expect.poll(async () => (await live(page)).channelLevels![0]).toBeGreaterThan(-20)
    const levels = (await live(page)).channelLevels!
    expect(levels[5]).toBeLessThan(-90)
    expect(Math.min(...levels.filter((_, i) => i !== 5))).toBeGreaterThan(-20)

    await viewButton(page, 'Spectrum').click()
    const sources = (await spectrum(page)).sources
    expect(sources.map((s) => s.label)).toEqual(['All instruments together', 'Kick', 'Snare', 'Bass DI', 'Guitar', 'Vox', 'Spare', 'Keys'])
    expect(sources.find((s) => s.label === 'Keys')?.channels).toBe(2)
    await expect(page.getByTestId('spectrum-layers').getByRole('button')).toHaveCount(7)
    await expectPeakNear(page, 'p3', 110)
    await expectPeakNear(page, 'p5', 440)
    const late = (await engine(page)) as unknown as { liveInput: { lateBlocks: number; placed: number } }
    console.log(`[bridge] ${JSON.stringify(late.liveInput)}`)

    // The interface disappears: the app says so and releases everything.
    bridge.fail()
    await expect(page.getByTestId('toast')).toContainText('may have been unplugged')
    await expect.poll(async () => (await live(page)).status).toBe('disconnected')
    expect((await engine(page)).state).toBe('empty')
    await expect.poll(() => bridge.closed).toBe(1)
  })

  test('Live AI plays the separated parts in sync, a fixed delay behind the input, and stops cleanly', async ({ page }) => {
    await installFakeInputs(page)
    await mockHealth(page)
    const ai = await mockLiveAi(page, { delaySeconds: 1 })
    await openApp(page)
    const dialog = await openDialog(page)
    await dialog.getByTestId('live-mode-ai').check()
    await expect(dialog.getByTestId('live-ai-info')).toContainText('Open-Unmix HQ')
    await expect(dialog.getByTestId('live-explainer')).toContainText('127.0.0.1')
    await dialog.getByTestId('live-start').click()
    await expect.poll(async () => (await live(page)).ai?.phase).toBe('running')
    await expect(page.getByTestId('track-title')).toHaveText('Live AI')
    await expect(page.locator('[data-testid^="stem-row-"]')).toHaveCount(4)
    await expect(page.getByTestId('live-ai-status')).toContainText(/Parts \d\.\d s behind the sound/)
    expect(ai.sampleRate).toBeGreaterThan(0)

    // The parts carry the separated sound: vocals = input, bass = half, drums silent.
    await expect.poll(async () => (await features(page)).stems.vocals?.level ?? 0, { timeout: 10_000 }).toBeGreaterThan(0.2)
    const f = (await features(page)).stems
    expect(f.drums.level).toBeLessThan(0.02)
    expect(f.bass.level).toBeGreaterThan(0.05)

    await viewButton(page, 'Spectrum').click()
    expect((await spectrum(page)).sources.map((s) => s.id)).toEqual(['input-now', 'all', ...AI_SOURCES])
    expect((await spectrum(page)).mixId).toBe('all')
    expect((await spectrum(page)).layers.map((l) => l.id)).toEqual(AI_SOURCES)
    await expectPeakNear(page, 'vocals', DESK.freq)
    await expectPeakNear(page, 'input-now', DESK.freq)
    expect((await spectrum(page)).layers.map((l) => l.id)).toEqual(['input-now'])
    expect((await spectrum(page)).waterfall?.plan).toBe('single')
    await expect(page.getByTestId('spectrum-view')).toContainText('Time follows the live input as it arrives.')
    await page.getByTestId('spectrum-source').selectOption('all')
    // The parts and the time axis share the delayed timeline.
    await expect(page.getByTestId('spectrum-view')).toContainText(/Time follows the separated parts, \d\.\d s behind the live input\./)
    expect((await spectrum(page)).waterfall?.plan).toBe('loudest')

    // Synchronisation: silence the input and time when the input and each part fall silent, all with the same raw meter.
    const timing = await page.evaluate(async () => {
      const w = window as unknown as {
        __fakeMic: { setLevel: (v: number) => void }
        __MU3D__: { read: (k: string) => unknown }
      }
      const read = () => w.__MU3D__.read('live') as {
        levels: { peakDb: number }
        partLevels: Record<string, number>
        ai: { delaySeconds: number; unsentBlocks: number; lateChunks: number }
      }
      // A dropped block from 3D startup also sounds like silence. Let any gaps
      // pass through the delay before measuring our deliberate falling edge.
      const deadline = performance.now() + 10000
      let stableSince = performance.now()
      let previous = read().ai
      for (;;) {
        await new Promise((r) => requestAnimationFrame(r))
        const { ai, partLevels } = read()
        const now = performance.now()
        if (now > deadline) throw new Error('No continuous Live AI tone before the sync measurement')
        if (ai.unsentBlocks !== previous.unsentBlocks || ai.lateChunks !== previous.lateChunks ||
            partLevels.vocals < -60 || partLevels.bass < -60) stableSince = now
        if (now - stableSince >= ai.delaySeconds * 1000) break
        previous = ai
      }
      const t0 = performance.now()
      w.__fakeMic.setLevel(0)
      const times: Record<string, number> = {}
      while (performance.now() - t0 < 5000 && Object.keys(times).length < 3) {
        await new Promise((r) => requestAnimationFrame(r))
        const now = performance.now() - t0
        const { levels, partLevels } = read()
        if (times.input === undefined && levels.peakDb < -60) times.input = now
        if (times.vocals === undefined && partLevels.vocals < -60) times.vocals = now
        if (times.bass === undefined && partLevels.bass < -60) times.bass = now
      }
      return times
    })
    const info = await live(page)
    console.log(
      `[live-ai] input silent after ${timing.input?.toFixed(0)} ms, vocals ${timing.vocals?.toFixed(0)} ms, bass ${timing.bass?.toFixed(0)} ms; delay setting ${info.ai?.delaySeconds} s; late ${info.ai?.lateChunks}`,
    )
    expect(timing.input).toBeLessThan(400)
    const partDelay = (timing.vocals - timing.input) / 1000
    expect(Math.abs(partDelay - info.ai!.delaySeconds!)).toBeLessThan(0.15)
    // Every part is placed on the same sample, so they fall silent in the same frame (one frame of reading jitter).
    expect(Math.abs(timing.vocals - timing.bass)).toBeLessThan(40)
    // Under the software renderer the page can, rarely, receive a result late; the scheduler then cuts it and raises the delay.
    expect(info.ai!.lateChunks).toBeLessThanOrEqual(2)

    // Stop: the service connection closes, the input is released and nothing keeps running.
    await page.getByTestId('live-stop').click()
    await expect(page.getByTestId('live-transport')).toHaveCount(0)
    await expect.poll(() => ai.closed).toBe(1)
    expect(ai.stops).toBe(1)
    expect(await mic<number>(page, 'liveTracks')).toBe(0)
    expect((await engine(page)).state).toBe('empty')
    const sentBefore = ai.blocks
    await page.waitForTimeout(500)
    expect(ai.blocks).toBe(sentBefore)
  })

  test('when Live AI fails, the same input continues as Live Mix without asking again', async ({ page }) => {
    await installFakeInputs(page)
    await mockHealth(page)
    const ai = await mockLiveAi(page, { failAfter: 8 })
    await openApp(page)
    const dialog = await openDialog(page)
    await dialog.getByTestId('live-mode-ai').check()
    await dialog.getByTestId('live-start').click()
    await expect(page.getByTestId('toast')).toContainText('Live AI stopped. The test separator stopped. The input is now shown as Live Mix.')
    await expect.poll(async () => (await live(page)).active?.mode).toBe('mix')
    await expect(page.getByTestId('track-title')).toHaveText('Live Mix')
    await expect(page.getByTestId('stem-row-live')).toBeVisible()
    expect((await live(page)).ai).toBeNull()
    expect(await mic<number>(page, 'totalTracks')).toBe(1)
    expect(await mic<number>(page, 'liveTracks')).toBe(1)
    await expect.poll(() => ai.closed).toBe(1)
    await expect.poll(async () => (await features(page)).stems.live?.level ?? 0).toBeGreaterThan(0.2)
  })

  test('without the AI model, Live AI explains why and never asks for the microphone', async ({ page }) => {
    await installFakeInputs(page)
    await mockHealth(page, health({ liveAi: { available: false, reason: 'PyTorch is not installed. Run start.ps1 to install it.' } }))
    await openApp(page)
    const dialog = await openDialog(page)
    await dialog.getByTestId('live-mode-ai').check()
    await expect(dialog.getByTestId('live-mode')).toContainText('Not available now: PyTorch is not installed.')
    await expect(dialog.getByTestId('live-start')).toBeDisabled()
    await expect(dialog.getByTestId('live-start-problem')).toContainText('PyTorch is not installed')
    // Live Mix still works.
    await dialog.getByTestId('live-mode-mix').check()
    await expect(dialog.getByTestId('live-start')).toBeEnabled()
    expect(await page.evaluate(() => (window as unknown as { __fakeMic: { calls: unknown[] } }).__fakeMic.calls.length)).toBe(0)
  })

  test('switching between modes, files and the demo leaves no input, socket or service running', async ({ page }) => {
    await installFakeInputs(page)
    await mockHealth(page)
    const ai = await mockLiveAi(page)
    const bridge = await mockBridge(page)
    await openApp(page)
    let dialog = await openDialog(page)
    await dialog.getByTestId('live-mode-ai').check()
    await dialog.getByTestId('live-start').click()
    await expect.poll(async () => (await live(page)).ai?.phase).toBe('running')

    // AI -> Mix while running: same device, the AI connection closes.
    await page.getByTestId('live-settings').click()
    dialog = page.getByRole('dialog', { name: 'Live input' })
    await dialog.getByTestId('live-mode-mix').check()
    await expect(dialog.getByTestId('live-switch')).toHaveText(/Switch to Live Mix/)
    await dialog.getByTestId('live-switch').click()
    await expect.poll(async () => (await live(page)).active?.mode).toBe('mix')
    await expect.poll(() => ai.closed).toBe(1)
    await expect(page.getByTestId('live-ai-status')).toHaveCount(0)
    expect(await mic<number>(page, 'liveTracks')).toBe(1)

    // Mix -> Studio through the bridge: the browser input is released.
    await page.getByTestId('live-settings').click()
    await dialog.getByTestId('live-mode-studio').check()
    await dialog.getByTestId('studio-source-bridge').check()
    await expect(dialog.getByTestId('live-bridge-device')).toHaveValue(BRIDGE_DEVICE.id)
    await dialog.getByTestId('live-switch').click()
    await expect.poll(async () => (await live(page)).active?.studioSource).toBe('bridge')
    expect(await mic<number>(page, 'liveTracks')).toBe(0)

    // The demo stops the bridge.
    await page.getByRole('button', { name: 'Demo signals', exact: true }).click()
    await expect(page.getByTestId('track-title')).toHaveText('Demo signals')
    await expect.poll(() => bridge.closed).toBe(1)
    expect(bridge.stops).toBe(1)
    expect((await live(page)).status).toBe('stopped')
    const info = await live(page)
    expect(info.services).toEqual({ ai: false, bridge: false, aiSent: 0 })
    expect(ai.connections).toBe(1)
    expect(bridge.connections).toBe(1)
  })
})
