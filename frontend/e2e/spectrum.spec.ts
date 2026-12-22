import { expect, test, type Page } from '@playwright/test'
import { engine, features, openApp, probe, setRange, startDemo } from './helpers'

/**
 * Spectrum view tests with exactly known signals: WAV files built here, so
 * the expected frequency and level are known to the decibel.
 */

interface SpectrumInfo {
  sourceId: string | null
  mixId: string | null
  amplitude: number
  layers: { id: string; color: string; peak: { hz: number; db: number } | null; amplitude: number; visible: boolean }[]
  camera: { azimuth: number; zoom: number } | null
  sources: { id: string; label: string; channels: number }[]
  channels: 'combined' | 'split'
  frames: number
  drawMs: number
  sampleRate: number | null
  topHz: number | null
  binHz: number | null
  peak: { hz: number; db: number } | null
  total: number | null
  left: number | null
  right: number | null
  inspectHz: number
  inspectDb: number | null
  bands: number[]
}

const spectrum = (page: Page) => probe<SpectrumInfo>(page, 'spectrum')

type Wave = (i: number, sampleRate: number) => number

/** A stereo WAV; `left` and `right` give each sample (-1..1). */
function makeWav(left: Wave, right: Wave = left, seconds = 6, format: 'pcm16' | 'float32' = 'pcm16'): Buffer {
  const sampleRate = 44100
  const bytes = format === 'float32' ? 4 : 2
  const frames = Math.floor(seconds * sampleRate)
  const data = Buffer.alloc(frames * 2 * bytes)
  const clamp = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)))
  for (let i = 0; i < frames; i++) {
    if (format === 'float32') {
      data.writeFloatLE(left(i, sampleRate), i * 8)
      data.writeFloatLE(right(i, sampleRate), i * 8 + 4)
    } else {
      data.writeInt16LE(clamp(left(i, sampleRate)), i * 4)
      data.writeInt16LE(clamp(right(i, sampleRate)), i * 4 + 2)
    }
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(format === 'float32' ? 3 : 1, 20)
  header.writeUInt16LE(2, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * bytes * 2, 28)
  header.writeUInt16LE(bytes * 2, 32)
  header.writeUInt16LE(bytes * 8, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

const sine = (hz: number, amplitude: number): Wave => (i, sr) => amplitude * Math.sin((2 * Math.PI * hz * i) / sr)
/** Amplitude of a sine at this many dBFS (a full-scale sine is 0 dBFS). */
const dbfs = (db: number) => 10 ** (db / 20)

function viewButton(page: Page, name: 'Universe' | 'Soundstage' | 'Spectrum') {
  return page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true })
}

async function playFile(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.getByTestId('file-input').first().setInputFiles({ name: `${name}.wav`, mimeType: 'audio/wav', buffer })
  await expect(page.getByTestId('track-title')).toHaveText(name)
  await page.getByTestId('play-button').click()
  await expect.poll(async () => (await engine(page)).state).toBe('playing')
}

test.describe('Spectrum view', () => {
  test.beforeEach(async ({ page }) => {
    // Files play as one whole mix without the separation service, so the signal is exactly the file.
    await page.route('**/api/health', (route) => route.fulfill({ status: 503, body: 'offline' }))
  })

  test('a 1 kHz tone at -6 dBFS reads at 1 kHz and -6 dBFS, independent of the volume; silence reads as no signal', async ({ page }) => {
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    await expect(page.getByTestId('spectrum-view')).toBeVisible()
    await expect(page.getByTestId('spectrum-view')).toContainText('Load a song, the demo or a live input')

    await playFile(page, 'tone-1k', makeWav(sine(1000, dbfs(-6)), undefined, 30))
    // The level settles within a few frames (0.12 s smoothing and an 8192-sample window that starts in silence).
    await expect.poll(async () => Math.abs(((await spectrum(page)).peak?.db ?? -200) + 6), { timeout: 15_000 }).toBeLessThan(0.5)
    const info = await spectrum(page)
    // Without separation the file is one part: the whole mix.
    expect(info.sources).toHaveLength(1)
    expect(info.layers.map((l) => l.id)).toEqual(['mix'])
    await expect(page.getByTestId('spectrum-layers')).toContainText('Full mix')
    expect(info.topHz).toBeGreaterThanOrEqual(20000)
    expect(Math.abs(info.peak!.hz - 1000)).toBeLessThan(info.binHz!)
    // The 1 kHz octave band holds the whole tone. Bands far away are far below it once the window has moved past the
    // abrupt start of the tone, which spreads energy over all frequencies for a moment.
    const bandIndex = 5
    expect(Math.abs(info.bands[bandIndex] + 6)).toBeLessThan(0.5)
    await expect.poll(async () => Math.max((await spectrum(page)).bands[0], (await spectrum(page)).bands[9])).toBeLessThan(-80)
    const loudest1k = /Loudest: (99\d Hz|1(\.0\d?)? kHz) at -6\.\d dBFS/
    await expect(page.getByTestId('spectrum-readout')).toContainText(loudest1k)
    await expect(page.getByTestId('spectrum-canvas')).toHaveAttribute('aria-label', loudest1k)

    // Inspect 1 kHz exactly with the slider: it reads the same level.
    await setRange(page, 'spectrum-inspect', Math.round((Math.log(1000 / 20) / Math.log(info.topHz! / 20)) * 1000))
    await expect.poll(async () => Math.abs((await spectrum(page)).inspectHz - 1000)).toBeLessThan(10)
    expect(Math.abs(((await spectrum(page)).inspectDb ?? -200) + 6)).toBeLessThan(1)

    // Volume at zero does not change the measurement, and the sound keeps playing.
    const before = (await engine(page)).lastStart
    await setRange(page, 'volume', 0)
    await page.waitForTimeout(600)
    const quiet = await spectrum(page)
    expect(Math.abs(quiet.peak!.db + 6)).toBeLessThan(0.5)
    expect((await engine(page)).lastStart).toEqual(before)
    await setRange(page, 'volume', 0.8)

    // Digital silence: nothing above the floor.
    await playFile(page, 'silence', makeWav(() => 0))
    await expect.poll(async () => (await spectrum(page)).total ?? 0, { timeout: 15_000 }).toBeLessThan(-130)
    await expect(page.getByTestId('spectrum-readout')).toContainText('Loudest: no signal')
    await expect(page.getByTestId('spectrum-bands')).not.toContainText(/-\d+\.\d/)
    expect((await spectrum(page)).amplitude).toBe(0)
  })

  test('opposite-phase stereo keeps its energy, and left and right can be read separately', async ({ page }) => {
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    // Left: 2 kHz at -6 dBFS. Right: the same tone inverted. Added sample by sample they would cancel to silence.
    await playFile(page, 'opposite', makeWav(sine(2000, dbfs(-6)), sine(2000, -dbfs(-6))))
    await expect.poll(async () => Math.abs(((await spectrum(page)).peak?.db ?? -200) + 6), { timeout: 15_000 }).toBeLessThan(0.5)
    let info = await spectrum(page)
    expect(Math.abs(info.peak!.hz - 2000)).toBeLessThan(info.binHz!)
    expect(info.amplitude).toBeCloseTo(dbfs(-6), 2)

    // A louder left side: 500 Hz at -6 dBFS left, -18 dBFS right.
    await playFile(page, 'left-heavy', makeWav(sine(500, dbfs(-6)), sine(500, dbfs(-18))))
    await page.getByRole('radio', { name: 'Left and right' }).check()
    await setRange(page, 'spectrum-inspect', Math.round((Math.log(500 / 20) / Math.log(info.topHz! / 20)) * 1000))
    await expect.poll(async () => Math.abs(((await spectrum(page)).left ?? -200) + 6), { timeout: 15_000 }).toBeLessThan(1)
    info = await spectrum(page)
    expect(info.channels).toBe('split')
    expect(Math.abs(info.left! + 6)).toBeLessThan(1)
    expect(Math.abs(info.right! + 18)).toBeLessThan(1)
    // Combined is the average power of both sides: 10*log10((10^-0.6 + 10^-1.8) / 2) = -8.75 dBFS.
    expect(Math.abs(info.inspectDb! + 8.75)).toBeLessThan(1)
    await expect(page.getByTestId('spectrum-readout')).toContainText(/left -6\.\d dBFS, right -1[78]\.\d dBFS/)
  })

  test('separated files show the supplied waves, with the real sum on both panels', async ({ page }) => {
    // Two stems cancel. Neither the sum of the powers nor an invented sine would be silent.
    const stems = [
      { name: 'vox', kind: 'vocals', label: 'Lead voice', url: '/api/vox.wav' },
      { name: 'keys', kind: 'piano', label: 'Stage piano', url: '/api/keys.wav' },
    ]
    await page.route('**/api/health', (route) => route.fulfill({ json: {
      status: 'ok', demucs_available: true, device_name: 'Test', default_model: 'test', models: [],
    } }))
    await page.route('**/api/tracks', (route) => route.fulfill({ json: route.request().method() === 'GET' ? [] : {
      id: 'test', title: 'cancel', model: 'test', status: 'completed', stems, folded: [],
    } }))
    for (const [i, stem] of stems.entries()) {
      // Chromium decodes positive and negative PCM16 with slightly different scales.
      const body = makeWav(sine(440, i === 0 ? 0.25 : -0.25), undefined, 15, 'float32')
      await page.route(`**${stem.url}`, (route) => route.fulfill({ contentType: 'audio/wav', body }))
    }
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    await playFile(page, 'cancel', makeWav(() => 0))
    await expect.poll(async () => (await spectrum(page)).layers.filter((l) => l.amplitude > 0.24).length).toBe(2)
    const info = await spectrum(page)
    expect(info.layers.map((l) => l.id)).toEqual(['vox', 'keys'])
    expect(info.layers.every((l) => Math.abs((l.peak?.hz ?? 0) - 440) < 6)).toBe(true)
    expect(info.mixId).toBe('all')
    expect(info.amplitude).toBe(0)
    expect(info.total).toBeLessThan(-120)
    await page.getByTestId('spectrum-layers').getByRole('button', { name: /Lead voice/ }).click()
    await expect(page.getByTestId('spectrum-bands')).toContainText('Lead voice')
    await expect.poll(async () => (await spectrum(page)).peak?.db ?? -140).toBeGreaterThan(-13)
    expect((await spectrum(page)).amplitude).toBe(0)
  })

  test('3D labels, camera and Flat keep the last measured frame while paused', async ({ page }) => {
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    await startDemo(page)
    const canvas = page.getByTestId('spectrum-canvas')
    const legend = page.getByTestId('spectrum-layers')
    await expect(legend.getByRole('button')).toHaveCount(6)
    await expect(canvas).toHaveAttribute('aria-label', /3D waveforms: .*Vocals.*Bass.*Time panel: All parts together/)
    await expect.poll(async () => (await spectrum(page)).amplitude).toBeGreaterThan(0.01)
    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await engine(page)).state).toBe('paused')
    const initial = await spectrum(page)
    const time = (await engine(page)).currentTime
    expect(new Set(initial.layers.map((l) => l.color)).size).toBe(6)
    expect(initial.camera).not.toBeNull()
    await canvas.press('ArrowLeft')
    await canvas.press('=')
    const moved = await spectrum(page)
    expect(moved.camera!.azimuth).toBeLessThan(initial.camera!.azimuth)
    expect(moved.camera!.zoom).toBeGreaterThan(initial.camera!.zoom)
    await canvas.press('Home')
    expect((await spectrum(page)).camera!.azimuth).toBeCloseTo(initial.camera!.azimuth)
    const box = (await canvas.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 32, y)
    await page.mouse.up()
    expect((await spectrum(page)).camera!.azimuth).not.toBeCloseTo(initial.camera!.azimuth)
    await page.keyboard.press('r')
    await expect.poll(async () => (await spectrum(page)).camera!.azimuth).toBeCloseTo(initial.camera!.azimuth)
    // This point is inside the low-frequency end of the blue panel at the home angle.
    await page.mouse.move(box.x + box.width * 0.18, box.y + box.height * 0.58)
    await expect.poll(async () => (await spectrum(page)).inspectHz).toBeLessThan(200)
    await legend.getByRole('button', { name: /Bass/ }).press('Enter')
    await expect(page.getByTestId('spectrum-source')).toHaveValue('bass')
    const bass = await spectrum(page)
    expect(bass.mixId).toBe('all')
    expect(bass.peak).toEqual(initial.layers.find((l) => l.id === 'bass')!.peak)
    await page.getByRole('button', { name: 'Hide Piano visual' }).click()
    await expect(canvas).not.toHaveAttribute('aria-label', /Piano/)
    await page.getByRole('checkbox', { name: 'Peak hold' }).uncheck()
    await page.getByRole('button', { name: 'Flat', exact: true }).click()
    await expect.poll(async () => (await spectrum(page)).camera).toBeNull()
    await expect(legend).toHaveCount(0)
    expect((await spectrum(page)).peak).toEqual(bass.peak)
    await page.getByRole('button', { name: '3D', exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'Peak hold' })).not.toBeChecked()
    await legend.getByRole('button', { name: /Bass/ }).click()
    expect((await spectrum(page)).peak).toEqual(initial.peak)
    await page.getByRole('button', { name: /^Select Vocals/ }).click()
    await page.getByTestId('instrument-card').getByRole('button', { name: 'Focus' }).click()
    await expect(page.getByTestId('spectrum-source')).toHaveValue('vocals')
    expect((await engine(page)).currentTime).toBeCloseTo(time)
  })

  test('the demo lists every part, and changing view or signal never interrupts playback', async ({ page }) => {
    await openApp(page)
    await startDemo(page)
    const started = (await engine(page)).lastStart
    await viewButton(page, 'Spectrum').click()
    await expect.poll(async () => (await spectrum(page)).frames).toBeGreaterThan(5)
    const info = await spectrum(page)
    expect(info.sources[0]).toMatchObject({ id: 'all', channels: 2 })
    expect(info.sources).toHaveLength(7)

    // Each separate part can be inspected. Bass and piano play from the first second of the demo.
    for (const id of ['bass', 'piano']) {
      expect(info.sources.map((s) => s.id)).toContain(id)
      await page.getByTestId('spectrum-source').selectOption(id)
      await expect.poll(async () => (await spectrum(page)).sourceId).toBe(id)
      await expect.poll(async () => (await spectrum(page)).peak?.db ?? -200, { timeout: 10_000 }).toBeGreaterThan(-40)
    }
    // Analysis for the Universe keeps running while it is hidden.
    const level = async () => Math.max(...Object.values((await features(page)).stems).map((f) => f.level))
    await expect.poll(level).toBeGreaterThan(0.05)

    // V cycles Universe -> Soundstage -> Spectrum -> Universe without touching the sound.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    for (const next of ['Universe', 'Soundstage', 'Spectrum'] as const) {
      await page.keyboard.press('v')
      await expect(viewButton(page, next)).toHaveAttribute('aria-pressed', 'true')
    }
    await expect(page.getByTestId('spectrum-view')).toBeVisible()
    const after = await engine(page)
    expect(after.state).toBe('playing')
    expect(after.lastStart).toEqual(started)
    expect(after.currentTime).toBeGreaterThan(0.5)

    // Leaving the view stops its drawing loop.
    await viewButton(page, 'Universe').click()
    await expect(page.getByTestId('spectrum-view')).toHaveCount(0)
    await expect.poll(() => probe(page, 'spectrum')).toBeUndefined()
    await expect(page.locator('canvas').first()).toBeVisible()
  })

  test('narrow windows keep the chart, controls and table usable', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 900 })
    await openApp(page)
    await startDemo(page)
    await viewButton(page, 'Spectrum').click()
    const canvas = page.getByTestId('spectrum-canvas')
    await expect(canvas).toBeVisible()
    const box = (await canvas.boundingBox())!
    expect(box.width).toBeGreaterThan(300)
    expect(box.height).toBeGreaterThan(120)
    await expect(page.getByTestId('spectrum-source')).toBeVisible()
    await expect(page.getByTestId('spectrum-inspect')).toBeVisible()
    await expect(page.getByTestId('spectrum-bands')).toBeAttached()
    await expect.poll(async () => (await spectrum(page)).frames).toBeGreaterThan(30)
    const drawMs = (await spectrum(page)).drawMs
    console.log(`[spectrum] draw ${drawMs} ms per frame at 720 px width`)
    expect(drawMs).toBeLessThan(16)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByTestId('spectrum-layers')).toBeInViewport()
    const panel = page.getByTestId('spectrum-view')
    await expect.poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    const slider = page.getByTestId('spectrum-inspect')
    await slider.press('Home')
    await expect(slider).toHaveAttribute('aria-valuetext', '20 Hz')
    await expect(slider).toBeInViewport()
  })
})
