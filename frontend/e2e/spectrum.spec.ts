import { expect, test, type Page } from '@playwright/test'
import { engine, features, openApp, probe, setRange, startDemo } from './helpers'

/**
 * Spectrum view tests with exactly known signals: WAV files built here, so
 * the expected frequency and level are known to the decibel.
 */

interface WaterfallInfo {
  style: 'lines' | 'mountain' | 'sonogram'
  level: number
  columns: number
  rows: number
  step: number
  oldest: number | null
  frontDb: number | null
  inspectOwner: string | null
  frontShare: Record<string, number>
  front: [number, number, number, number]
  plan: 'loudest' | 'parts' | 'single' | 'level' | null
  colour: 'loudest' | 'parts' | 'level'
  seconds: number
}

interface SpectrumInfo {
  sourceId: string | null
  mixId: string | null
  layers: { id: string; label: string; color: string; peak: { hz: number; db: number } | null; total: number; visible: boolean }[]
  camera: { azimuth: number; polar: number; zoom: number } | null
  history: { slices: number; sliceSeconds: number; newest: number | null; clears: number }
  waterfall: WaterfallInfo | null
  sources: { id: string; label: string; channels: number }[]
  channels: 'combined' | 'split'
  frames: number
  drawMs: number
  sceneMs: number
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
    // The newest row of the waterfall holds the same calibrated level. One file is one colour, never invented parts.
    await expect.poll(async () => Math.abs(((await spectrum(page)).waterfall?.frontDb ?? -200) + 6)).toBeLessThan(1)
    expect((await spectrum(page)).waterfall?.plan).toBe('single')
    await expect(page.getByTestId('spectrum-colour-note')).toContainText('no separate parts')
    await expect(page.getByTestId('spectrum-canvas')).toHaveAttribute('aria-label', /Waterfall, Lines, last 5 seconds, newest at the front\. Full mix only/)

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
    expect((await spectrum(page)).layers[0].total).toBeLessThan(-130)
  })

  test('opposite-phase stereo keeps its energy, and left and right can be read separately', async ({ page }) => {
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    // Left: 2 kHz at -6 dBFS. Right: the same tone inverted. Added sample by sample they would cancel to silence.
    await playFile(page, 'opposite', makeWav(sine(2000, dbfs(-6)), sine(2000, -dbfs(-6))))
    await expect.poll(async () => Math.abs(((await spectrum(page)).peak?.db ?? -200) + 6), { timeout: 15_000 }).toBeLessThan(0.5)
    let info = await spectrum(page)
    expect(Math.abs(info.peak!.hz - 2000)).toBeLessThan(info.binHz!)
    // The total keeps the energy of both sides: -6 dBFS, not silence.
    expect(Math.abs(info.total! + 6)).toBeLessThan(0.5)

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

  test('separated parts colour the waterfall where each one is loudest, and parts that cancel stay silent', async ({ page }) => {
    // At 440 Hz the two parts cancel exactly; neither adding their powers nor an invented wave would be silent.
    // Elsewhere each part has its own tone: the voice at 6 kHz and the piano at 2 kHz, both at -18 dBFS.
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
    const waves: Wave[] = [
      (i, sr) => sine(440, 0.25)(i, sr) + sine(6000, 0.125)(i, sr),
      (i, sr) => sine(440, -0.25)(i, sr) + sine(2000, 0.125)(i, sr),
    ]
    for (const [i, stem] of stems.entries()) {
      // Chromium decodes positive and negative PCM16 with slightly different scales.
      const body = makeWav(waves[i], undefined, 20, 'float32')
      await page.route(`**${stem.url}`, (route) => route.fulfill({ contentType: 'audio/wav', body }))
    }
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    await playFile(page, 'cancel', makeWav(() => 0))
    await expect.poll(async () => (await spectrum(page)).layers.filter((l) => (l.peak?.db ?? -200) > -13).length).toBe(2)
    const info = await spectrum(page)
    expect(info.layers.map((l) => l.id)).toEqual(['vox', 'keys'])
    expect(info.layers.every((l) => Math.abs((l.peak?.hz ?? 0) - 440) < 6)).toBe(true)
    expect(info.mixId).toBe('all')
    expect(info.waterfall?.plan).toBe('loudest')
    // The real sum: two tones at -18 dBFS, so -15 dBFS in total, and nothing at 440 Hz.
    expect(Math.abs(info.total! + 15)).toBeLessThan(1)
    const inspect = (hz: number) => setRange(page, 'spectrum-inspect', Math.round((Math.log(hz / 20) / Math.log(info.topHz! / 20)) * 1000))
    const readout = page.getByTestId('spectrum-readout')
    await inspect(440)
    await expect.poll(async () => (await spectrum(page)).inspectDb ?? 0).toBeLessThan(-100)
    await expect.poll(async () => (await spectrum(page)).waterfall?.frontDb ?? 0).toBeLessThan(-100)
    expect((await spectrum(page)).waterfall?.inspectOwner).toBeNull()
    await expect(readout).toContainText('Loudest part here: none')
    await inspect(2000)
    await expect.poll(async () => (await spectrum(page)).waterfall?.inspectOwner).toBe('keys')
    await expect(readout).toContainText('Loudest part here: Stage piano')
    await expect(page.getByTestId('spectrum-canvas')).toHaveAttribute('aria-label', /Loudest part at [\d.]+ kHz: Stage piano/)
    await inspect(6000)
    await expect.poll(async () => (await spectrum(page)).waterfall?.inspectOwner).toBe('vox')
    await expect(readout).toContainText('Loudest part here: Lead voice')
    const share = (await spectrum(page)).waterfall!.frontShare
    expect(Object.keys(share).sort()).toEqual(['keys', 'vox'])
    // Octave bands: 500 Hz has no leader (the parts cancel), 2 kHz is the piano, 8 kHz the voice.
    const owners = page.getByTestId('spectrum-band-owners').locator('td')
    await expect(owners.nth(4)).toHaveText('—')
    await expect(owners.nth(6)).toHaveText('Stage piano')
    await expect(owners.nth(8)).toHaveText('Lead voice')

    // One see-through waterfall per part, and a heat map of the sum.
    await page.getByTestId('spectrum-colour').selectOption('parts')
    await expect.poll(async () => (await spectrum(page)).waterfall?.plan).toBe('parts')
    await page.getByTestId('spectrum-colour').selectOption('level')
    await expect.poll(async () => (await spectrum(page)).waterfall?.plan).toBe('level')
    await expect(page.getByTestId('spectrum-heat-scale')).toBeVisible()
    await page.getByTestId('spectrum-colour').selectOption('loudest')

    // One part alone, in its own colour.
    await page.getByTestId('spectrum-layers').getByRole('button', { name: /Lead voice/ }).click()
    await expect(page.getByTestId('spectrum-bands')).toContainText('Lead voice')
    await expect.poll(async () => (await spectrum(page)).waterfall?.plan).toBe('single')
    await expect(page.getByTestId('spectrum-colour-note')).toContainText('Lead voice alone')
    await expect.poll(async () => (await spectrum(page)).peak?.db ?? -140).toBeGreaterThan(-13)
  })

  test('waterfall labels, camera, styles and Flat keep the last measured frame while paused', async ({ page }) => {
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    await startDemo(page)
    const canvas = page.getByTestId('spectrum-canvas')
    const legend = page.getByTestId('spectrum-layers')
    await expect(legend.getByRole('button')).toHaveCount(6)
    await expect(canvas).toHaveAttribute('aria-label', /Waterfall, Lines, last 5 seconds, newest at the front\. Colour shows the loudest part at each frequency and moment: Vocals.*Bass.*Frequency spectrum of All parts together/)
    await expect.poll(async () => (await spectrum(page)).history.slices, { timeout: 20_000 }).toBeGreaterThan(20)
    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await engine(page)).state).toBe('paused')
    const initial = await spectrum(page)
    const time = (await engine(page)).currentTime
    expect(new Set(initial.layers.map((l) => l.color)).size).toBe(6)
    expect(initial.camera).not.toBeNull()
    expect(initial.waterfall).toMatchObject({ style: 'lines', plan: 'loudest', seconds: 5 })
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
    // Just above the low end of the front edge: the newest spectrum, at low frequencies.
    const [x0, y0, x1] = (await spectrum(page)).waterfall!.front
    await page.mouse.move(box.x + x0 + (x1 - x0) * 0.1, box.y + y0 - 8)
    await expect.poll(async () => (await spectrum(page)).inspectHz).toBeLessThan(200)

    // Styles and colours redraw the same stored history: nothing is cleared while paused.
    await page.getByTestId('spectrum-style').selectOption('mountain')
    await expect.poll(async () => (await spectrum(page)).waterfall?.style).toBe('mountain')
    await page.getByTestId('spectrum-style').selectOption('sonogram')
    await expect.poll(async () => (await spectrum(page)).waterfall?.style).toBe('sonogram')
    // The sonogram draws every slice and is seen from above.
    const sonogram = await spectrum(page)
    expect(sonogram.waterfall!.step).toBe(1)
    expect(sonogram.camera!.polar).toBeLessThan(0.5)
    await setRange(page, 'spectrum-history', 2)
    await expect.poll(async () => (await spectrum(page)).waterfall?.oldest ?? 99).toBeLessThanOrEqual(2)
    await expect(page.getByTestId('spectrum-history')).toHaveAttribute('aria-valuetext', '2 seconds')
    await expect(canvas).toHaveAttribute('aria-label', /Waterfall, Sonogram \(top view\), last 2 seconds/)
    await setRange(page, 'spectrum-history', 5)
    await page.getByTestId('spectrum-style').selectOption('lines')
    expect((await spectrum(page)).history).toEqual(initial.history)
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

  test('the waterfall follows playback time: a slice per 50 ms, still while paused, and a fresh start after a seek', async ({ page }) => {
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    await startDemo(page)
    await expect.poll(async () => (await spectrum(page)).history.slices, { timeout: 20_000 }).toBeGreaterThan(30)
    // The newest slice follows the audio clock, whatever the frame rate.
    const a = await spectrum(page)
    const ta = (await engine(page)).currentTime
    await page.waitForTimeout(1500)
    const b = await spectrum(page)
    const tb = (await engine(page)).currentTime
    expect(a.history.sliceSeconds).toBe(0.05)
    expect(Math.abs(b.history.newest! - a.history.newest! - (tb - ta))).toBeLessThan(0.25)
    expect(b.history.newest!).toBeLessThanOrEqual(tb + 0.05)
    expect(b.history.slices - a.history.slices).toBeGreaterThan(20)

    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await engine(page)).state).toBe('paused')
    await page.waitForTimeout(300)
    const paused = await spectrum(page)
    await page.waitForTimeout(800)
    const still = await spectrum(page)
    expect(still.history).toEqual(paused.history)
    // Nothing changes while paused, so nothing is redrawn.
    expect(still.frames).toBe(paused.frames)
    await expect(page.getByTestId('spectrum-view')).toContainText('Paused: the waterfall stands still.')

    // A seek starts a new history at the new position.
    await setRange(page, 'timeline', 3)
    await expect.poll(async () => (await spectrum(page)).history.clears).toBe(paused.history.clears + 1)
    expect((await spectrum(page)).history.slices).toBe(0)
    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await spectrum(page)).history.slices).toBeGreaterThan(5)
    const resumed = await spectrum(page)
    expect(resumed.history.newest!).toBeGreaterThanOrEqual(3)
    expect(resumed.history.newest!).toBeLessThan((await engine(page)).currentTime + 0.05)
    // Restart does the same.
    await page.getByRole('button', { name: /restart/i }).click()
    await expect.poll(async () => (await spectrum(page)).history.clears).toBe(paused.history.clears + 2)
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
