import { expect, test, type Page } from '@playwright/test'
import { engine, openApp, probe, setRange, startDemo } from './helpers'

interface StageStem {
  channels: number
  evidence: string
  pan: number
  width: number
  depth: number
  depthConfidence: string
  audibleTime: number
  level: number
}

interface StageInfo {
  active: boolean
  playing: boolean
  ageMs: number
  topHz: number
  bandCenters: number[]
  stems: Record<string, StageStem>
}

interface CameraInfo {
  position: [number, number, number]
  target: [number, number, number]
  animating: boolean
}

const stage = (page: Page) => probe<StageInfo>(page, 'soundstage')

/** A 16-bit WAV with a 220 Hz tone: one channel, or two identical channels. */
function makeWav(channels: 1 | 2, seconds = 4, sampleRate = 44100): Buffer {
  const frames = Math.floor(seconds * sampleRate)
  const bytes = 2 * channels
  const data = Buffer.alloc(frames * bytes)
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.4 * 32767)
    for (let c = 0; c < channels; c++) data.writeInt16LE(v, i * bytes + c * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * bytes, 28)
  header.writeUInt16LE(bytes, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

function viewButton(page: Page, name: 'Universe' | 'Soundstage' | 'Spectrum') {
  return page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true })
}

async function openSoundstage(page: Page) {
  await viewButton(page, 'Soundstage').click()
  await expect(viewButton(page, 'Soundstage')).toHaveAttribute('aria-pressed', 'true')
  // In narrow windows the panel starts closed, but its content is still there for when it is opened.
  await expect(page.getByTestId('soundstage-panel')).toBeAttached()
}

/** Waits until the camera has finished moving and returns its viewing direction (unit vector from target to camera). */
async function settledDirection(page: Page): Promise<[number, number, number]> {
  await expect.poll(async () => (await probe<CameraInfo>(page, 'camera')).animating, { timeout: 30_000 }).toBe(false)
  const c = await probe<CameraInfo>(page, 'camera')
  const d = c.position.map((v, i) => v - c.target[i])
  const len = Math.hypot(...d)
  return d.map((v) => v / len) as [number, number, number]
}

test.describe('Soundstage', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
  })

  test('switching views changes only the picture, never the audio', async ({ page }) => {
    await startDemo(page)
    await page.waitForTimeout(1000)
    const before = await engine(page)
    await openSoundstage(page)
    await expect(page.getByTestId('soundstage-legend')).toBeVisible()
    await expect(page.getByRole('main')).toHaveAccessibleName('3D soundstage')
    await page.waitForTimeout(1500)
    const during = await engine(page)
    expect(during.state).toBe('playing')
    expect(during.lastStart, 'no restart or re-sync of the stems').toEqual(before.lastStart)
    expect(during.gainTargets, 'mute/solo gains untouched').toEqual(before.gainTargets)
    expect(during.currentTime).toBeGreaterThan(before.currentTime)
    const info = await stage(page)
    expect(info.active).toBe(true)
    expect(info.topHz).toBeGreaterThanOrEqual(20000)
    expect(info.bandCenters[0]).toBeLessThan(25)

    // The keyboard shortcut moves on to the Spectrum and back to the Universe, still without touching playback.
    await page.keyboard.press('v')
    await expect(viewButton(page, 'Spectrum')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('soundstage-panel')).toHaveCount(0)
    await page.keyboard.press('v')
    await expect(viewButton(page, 'Universe')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('soundstage-panel')).toHaveCount(0)
    const after = await engine(page)
    expect(after.lastStart).toEqual(before.lastStart)
    expect(after.state).toBe('playing')
    expect((await stage(page)).active).toBe(false)
  })

  test('places each demo instrument by its measured stereo position and evidence', async ({ page }) => {
    await startDemo(page)
    await openSoundstage(page)
    await setRange(page, 'timeline', 12)
    await expect.poll(async () => (await engine(page)).currentTime, { timeout: 30_000, intervals: [500] }).toBeGreaterThan(18.5)
    const info = await stage(page)
    const s = info.stems
    const summary = JSON.stringify(
      Object.fromEntries(Object.entries(s).map(([id, v]) => [id, { evidence: v.evidence, pan: v.pan, width: v.width, depth: v.depth, confidence: v.depthConfidence }])),
    )
    test.info().annotations.push({ type: 'soundstage', description: summary })
    console.log(`[soundstage] ${summary}`)
    // Demo placement: guitar 60% left, piano 50% right, vocals centre; strings wide with reverb.
    expect(s.guitar.pan).toBeLessThan(-0.3)
    expect(s.piano.pan).toBeGreaterThan(0.3)
    expect(Math.abs(s.vocals.pan)).toBeLessThan(0.15)
    expect(s.strings.width).toBeGreaterThan(s.vocals.width + 0.2)
    // Drums and bass are rendered with identical left and right: exact centre and no stereo depth clues.
    // Only the fade clue can still give a rough (low confidence) depth.
    for (const id of ['drums', 'bass']) {
      expect(s[id].evidence, id).toBe('identical')
      expect(s[id].depthConfidence, id).not.toBe('medium')
    }
    for (const id of ['vocals', 'piano', 'guitar', 'strings']) expect(s[id].evidence, id).toBe('stereo')
    if (s.strings.depthConfidence !== 'none' && s.vocals.depthConfidence !== 'none') {
      expect(s.strings.depth, 'reverberant strings sit further back than dry vocals').toBeGreaterThan(s.vocals.depth)
    }

    // The same readings as text.
    const table = page.getByTestId('soundstage-table')
    await expect(table.locator('tr[data-stem="guitar"]')).toContainText(/Left \d+%/)
    await expect(table.locator('tr[data-stem="piano"]')).toContainText(/Right \d+%/)
    await expect(table.locator('tr[data-stem="drums"]')).toContainText('no width (identical)')
    await expect(page.getByTestId('soundstage-notes').locator('li[data-stem="drums"]')).toContainText('Left and right are identical')
    await expect(page.getByRole('region', { name: /where each part sits/i })).toHaveAttribute('tabindex', '0')
  })

  test('perspective, depth and response settings work while the music plays', async ({ page }) => {
    await startDemo(page)
    await openSoundstage(page)
    const perspective = page.getByRole('group', { name: 'Perspective' })
    const front = await settledDirection(page)
    expect(front[2], 'front view looks along the depth axis').toBeGreaterThan(0.9)

    await perspective.getByRole('button', { name: 'Top', exact: true }).click()
    await expect(perspective.getByRole('button', { name: 'Top', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(perspective.getByRole('button', { name: 'Front', exact: true })).toHaveAttribute('aria-pressed', 'false')
    expect((await settledDirection(page))[1], 'top view looks down').toBeGreaterThan(0.9)

    await perspective.getByRole('button', { name: 'Side', exact: true }).click()
    expect((await settledDirection(page))[0], 'side view looks along the left-right axis').toBeGreaterThan(0.9)

    // On screen, every instrument stays in the free area between the panels.
    const slots = await probe<Record<string, { x: number; y: number; visible: boolean }>>(page, 'slots')
    expect(Object.keys(slots)).toHaveLength(6)
    for (const [id, p] of Object.entries(slots)) expect(p.visible, `${id} on screen`).toBe(true)

    const depth = page.getByRole('switch', { name: 'Depth (estimate)' })
    await depth.click()
    await expect(depth).not.toBeChecked()
    await expect(page.getByTestId('soundstage-legend')).toContainText('Depth estimate hidden')
    await depth.click()
    await expect(depth).toBeChecked()

    await setRange(page, 'setting-stageResponse', 2)
    await expect(page.getByRole('slider', { name: 'Response time' })).toHaveAttribute('aria-valuetext', '2.00 seconds')
    expect((await engine(page)).state).toBe('playing')
  })

  test('switching views back and forth does not pile up GPU resources', async ({ page }) => {
    await page.getByRole('switch', { name: 'Adapt quality to frame rate' }).click()
    await startDemo(page)
    const geometries = async () => {
      await page.waitForTimeout(2000)
      return (await probe<{ renderer: { geometries: number; textures: number } }>(page, 'perf')).renderer
    }
    await openSoundstage(page)
    const first = await geometries()
    for (let i = 0; i < 3; i++) {
      await viewButton(page, 'Universe').click()
      await geometries()
      await viewButton(page, 'Soundstage').click()
    }
    const last = await geometries()
    test.info().annotations.push({ type: 'resources', description: JSON.stringify({ first, last }) })
    expect(last.geometries).toBeLessThanOrEqual(first.geometries + 2)
    expect(last.textures).toBeLessThanOrEqual(first.textures + 2)
  })

  test('mono files and identical channels are reported honestly', async ({ page }) => {
    await page.route('**/api/health', (route) => route.fulfill({ status: 503, body: 'offline' }))
    await openSoundstage(page)
    const cases = [
      { name: 'mono-tone', buffer: makeWav(1), evidence: 'mono-file', cell: 'no width (mono file)', note: 'Mono file' },
      { name: 'twin-tone', buffer: makeWav(2), evidence: 'identical', cell: 'no width (identical)', note: 'Left and right are identical' },
    ]
    for (const c of cases) {
      await page.getByTestId('file-input').first().setInputFiles({ name: `${c.name}.wav`, mimeType: 'audio/wav', buffer: c.buffer })
      await expect(page.getByTestId('track-title')).toHaveText(c.name)
      await page.getByTestId('play-button').click()
      await expect.poll(async () => Object.values((await stage(page)).stems)[0]?.evidence, { timeout: 30_000 }).toBe(c.evidence)
      const info = Object.values((await stage(page)).stems)[0]
      expect(info.channels).toBe(c.evidence === 'mono-file' ? 1 : 2)
      expect(Math.abs(info.pan)).toBeLessThan(0.01)
      expect(info.depthConfidence).not.toBe('medium')
      await expect(page.getByTestId('soundstage-table')).toContainText(c.cell)
      const notes = page.getByTestId('soundstage-notes')
      await expect(notes).toContainText(c.note)
      await expect(notes).toContainText('Whole song, not separated')
      await page.getByTestId('play-button').click()
    }
  })

  test('narrow windows keep the stage and legend clear of the controls', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 900 })
    await openApp(page)
    await startDemo(page)
    await openSoundstage(page)
    await page.waitForTimeout(500)
    await settledDirection(page)
    const legend = await page.getByTestId('soundstage-legend').boundingBox()
    const transport = await page.getByTestId('play-button').boundingBox()
    expect(legend && transport).toBeTruthy()
    expect(legend!.y + legend!.height, 'legend sits above the transport bar').toBeLessThanOrEqual(transport!.y)
    expect(legend!.x).toBeGreaterThanOrEqual(0)
    expect(legend!.x + legend!.width).toBeLessThanOrEqual(720)
    const slots = await probe<Record<string, { x: number; y: number; visible: boolean }>>(page, 'slots')
    for (const [id, p] of Object.entries(slots)) {
      expect(p.visible, `${id} on screen`).toBe(true)
      expect(p.y, `${id} above the legend`).toBeLessThan(legend!.y)
    }
  })
})
