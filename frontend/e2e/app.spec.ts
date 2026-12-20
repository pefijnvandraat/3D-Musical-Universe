import { expect, test, type Page } from '@playwright/test'
import { engine, expectAlignedStart, features, openApp, probe, setRange, startDemo } from './helpers'

interface PerfInfo {
  fps: number
  averageFps: number
  p95FrameMs: number
  samples: number
  quality: string
  qualityChanges: number
  dpr: number
  webgl: string
  renderer: { geometries: number; textures: number; programs: number; calls: number; triangles: number; points: number; lines: number }
}

interface CameraInfo {
  position: [number, number, number]
  target: [number, number, number]
  distance: number
  autoRotate: boolean
  animating: boolean
}

const DEFAULT_CAMERA: [number, number, number] = [0, 17, 24.5]

/** A short 16-bit stereo WAV with a 220 Hz tone, built in memory. */
function makeWav(seconds = 2, sampleRate = 44100): Buffer {
  const frames = Math.floor(seconds * sampleRate)
  const data = Buffer.alloc(frames * 4)
  for (let i = 0; i < frames; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.4 * 32767)
    data.writeInt16LE(v, i * 4)
    data.writeInt16LE(v, i * 4 + 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(2, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 4, 28)
  header.writeUInt16LE(4, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

async function seekTo(page: Page, seconds: number) {
  await setRange(page, 'timeline', seconds)
}

async function levelsAfter(page: Page, seconds: number, waitMs = 1800) {
  await seekTo(page, seconds)
  await page.waitForTimeout(waitMs)
  const f = await features(page)
  return Object.fromEntries(Object.entries(f.stems).map(([id, s]) => [id, s.level])) as Record<string, number>
}

test.describe('Music Universe 3D', () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page)
  })

  test('renders the 3D universe with WebGL', async ({ page }) => {
    await expect(page.locator('canvas')).toBeVisible()
    await expect
      .poll(async () => (await probe<PerfInfo>(page, 'perf')).renderer.calls, { message: 'the scene issues draw calls' })
      .toBeGreaterThan(0)
    const perf = await probe<PerfInfo>(page, 'perf')
    expect(perf.webgl).toBe('webgl2')
  })

  test('demo stems start together and the playback clock follows real time', async ({ page }) => {
    await startDemo(page)
    const info = await engine(page)
    expect(info.stemCount).toBe(6)
    expect(info.activeSources).toBe(6)
    expectAlignedStart(info, 0)

    const a = await page.evaluate(() => ({ t: (window as any).__MU3D__.read('engine').currentTime, wall: performance.now() }))
    await page.waitForTimeout(3000)
    const b = await page.evaluate(() => ({ t: (window as any).__MU3D__.read('engine').currentTime, wall: performance.now() }))
    const audioElapsed = b.t - a.t
    const wallElapsed = (b.wall - a.wall) / 1000
    test.info().annotations.push({
      type: 'clock',
      description: `audio advanced ${audioElapsed.toFixed(3)} s while wall clock advanced ${wallElapsed.toFixed(3)} s`,
    })
    expect(Math.abs(audioElapsed - wallElapsed)).toBeLessThan(0.15)
  })

  test('seeking, pausing and restarting keep every stem on the same position', async ({ page }) => {
    await startDemo(page)
    await seekTo(page, 18)
    let info = await engine(page)
    expectAlignedStart(info, 18)
    expect(info.activeSources).toBe(6)
    expect(info.currentTime).toBeGreaterThanOrEqual(17.9)
    expect(info.currentTime).toBeLessThan(19)

    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await engine(page)).state).toBe('paused')
    const pausedAt = (await engine(page)).currentTime
    await page.waitForTimeout(800)
    expect((await engine(page)).currentTime).toBeCloseTo(pausedAt, 5)

    await seekTo(page, 25)
    expect((await engine(page)).currentTime).toBeCloseTo(25, 1)
    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await engine(page)).state).toBe('playing')
    expectAlignedStart(await engine(page), 25)

    await page.getByRole('button', { name: 'Restart from the beginning' }).click()
    info = await engine(page)
    expectAlignedStart(info, 0)
    expect(info.currentTime).toBeLessThan(1)
  })

  test('each instrument reacts only to its own stem', async ({ page }) => {
    await startDemo(page)
    // Intro (0-4 s): only strings and piano play.
    const intro = await levelsAfter(page, 0.5)
    // Breakdown (20-24 s): only vocals and piano play.
    const breakdown = await levelsAfter(page, 20.4)
    // Groove (4-12 s): strings, piano, bass and drums play, no vocals or guitar.
    const groove = await levelsAfter(page, 6)
    test.info().annotations.push({ type: 'levels', description: JSON.stringify({ intro, breakdown, groove }) })

    for (const id of ['strings', 'piano']) expect(intro[id], `${id} in intro`).toBeGreaterThan(0.2)
    for (const id of ['vocals', 'drums', 'bass', 'guitar']) expect(intro[id], `${id} in intro`).toBeLessThan(0.05)

    for (const id of ['vocals', 'piano']) expect(breakdown[id], `${id} in breakdown`).toBeGreaterThan(0.2)
    for (const id of ['drums', 'bass', 'guitar', 'strings']) expect(breakdown[id], `${id} in breakdown`).toBeLessThan(0.05)

    for (const id of ['drums', 'bass']) expect(groove[id], `${id} in groove`).toBeGreaterThan(0.2)
    for (const id of ['vocals', 'guitar']) expect(groove[id], `${id} in groove`).toBeLessThan(0.05)

    const before = (await features(page)).stems
    await page.waitForTimeout(3000)
    const after = (await features(page)).stems
    expect(after.drums.onsetCount, 'drum hits are detected during the groove').toBeGreaterThan(before.drums.onsetCount)
    expect(after.vocals.onsetCount, 'silent vocals report no hits').toBe(before.vocals.onsetCount)
  })

  test('solo and mute change what is heard; selection and visibility do not', async ({ page }) => {
    await startDemo(page)
    const solo = page.getByRole('button', { name: 'Solo Drums' })
    await solo.click()
    await expect(solo).toHaveAttribute('aria-pressed', 'true')
    expect((await engine(page)).gainTargets).toEqual({ vocals: 0, drums: 1, bass: 0, piano: 0, guitar: 0, strings: 0 })

    await page.getByRole('button', { name: 'Solo Bass' }).click()
    expect((await engine(page)).gainTargets).toEqual({ vocals: 0, drums: 1, bass: 1, piano: 0, guitar: 0, strings: 0 })

    const mute = page.getByRole('button', { name: 'Mute Drums' })
    await mute.click()
    await expect(mute).toHaveAttribute('aria-pressed', 'true')
    expect((await engine(page)).gainTargets).toEqual({ vocals: 0, drums: 0, bass: 1, piano: 0, guitar: 0, strings: 0 })

    await page.getByRole('button', { name: 'Restore full mix' }).click()
    expect((await engine(page)).gainTargets).toEqual({ vocals: 1, drums: 1, bass: 1, piano: 1, guitar: 1, strings: 1 })
    await expect(solo).toHaveAttribute('aria-pressed', 'false')

    // Visual selection and visibility never touch the audio.
    await page.getByRole('button', { name: /^Select Piano/ }).click()
    const card = page.getByTestId('instrument-card')
    await expect(card.getByRole('heading', { name: 'Piano' })).toBeVisible()
    await page.getByRole('button', { name: 'Hide Vocals visual' }).click()
    expect((await engine(page)).gainTargets).toEqual({ vocals: 1, drums: 1, bass: 1, piano: 1, guitar: 1, strings: 1 })

    // The card's own audio buttons act on the selected instrument.
    await card.getByRole('button', { name: 'Mute' }).click()
    await expect(card.getByRole('button', { name: 'Mute' })).toHaveAttribute('aria-pressed', 'true')
    expect((await engine(page)).gainTargets.piano).toBe(0)
    await card.getByRole('button', { name: 'Full mix' }).click()
    expect((await engine(page)).gainTargets.piano).toBe(1)

    // A muted part keeps being analysed so its visual can still move (dimmed).
    await page.getByRole('button', { name: 'Mute Piano' }).click()
    await seekTo(page, 1)
    await page.waitForTimeout(1500)
    expect((await features(page)).stems.piano.level).toBeGreaterThan(0.2)
  })

  test('camera can be rotated, zoomed, auto-orbited and reset', async ({ page }) => {
    await startDemo(page, false)
    const start = await probe<CameraInfo>(page, 'camera')
    expect(start.position[0]).toBeCloseTo(DEFAULT_CAMERA[0], 1)

    await page.mouse.move(640, 190)
    await page.mouse.down()
    await page.mouse.move(760, 210, { steps: 8 })
    await page.mouse.up()
    await expect
      .poll(async () => Math.abs((await probe<CameraInfo>(page, 'camera')).position[0]), { message: 'drag rotates the camera' })
      .toBeGreaterThan(1)

    const beforeZoom = (await probe<CameraInfo>(page, 'camera')).distance
    await page.mouse.move(640, 190)
    await page.mouse.wheel(0, -600)
    await expect
      .poll(async () => (await probe<CameraInfo>(page, 'camera')).distance, { message: 'scrolling zooms in' })
      .toBeLessThan(beforeZoom - 1)

    await page.getByRole('switch', { name: 'Automatic camera orbit' }).click()
    await expect.poll(async () => (await probe<CameraInfo>(page, 'camera')).autoRotate).toBe(true)
    await page.getByRole('switch', { name: 'Automatic camera orbit' }).click()

    await page.getByRole('button', { name: 'Reset camera' }).first().click()
    await expect
      .poll(
        async () => {
          const c = await probe<CameraInfo>(page, 'camera')
          return Math.hypot(c.position[0] - DEFAULT_CAMERA[0], c.position[1] - DEFAULT_CAMERA[1], c.position[2] - DEFAULT_CAMERA[2])
        },
        { message: 'reset returns to the starting view', timeout: 15_000 },
      )
      .toBeLessThan(0.3)
  })

  test('clicking an instrument in the 3D scene selects it without changing the audio', async ({ page }) => {
    await startDemo(page, false)
    await page.getByRole('button', { name: 'Hide instruments panel' }).click()
    await page.getByRole('button', { name: 'Hide visualization settings' }).click()
    await page.waitForTimeout(1500)
    const slots = await probe<Record<string, { x: number; y: number; visible: boolean }>>(page, 'slots')
    const target = slots.bass
    expect(target.visible).toBe(true)
    await page.mouse.click(target.x, target.y)
    await expect.poll(async () => (await probe<{ selectedId: string | null }>(page, 'stores')).selectedId).toBe('bass')
    expect((await engine(page)).gainTargets.bass).toBe(1)
    // Clicking empty space clears the selection.
    await page.mouse.click(640, 140)
    await expect.poll(async () => (await probe<{ selectedId: string | null }>(page, 'stores')).selectedId).toBeNull()
  })

  test('full screen can be switched on and off', async ({ page }) => {
    const button = page.getByRole('button', { name: 'Enter full screen' })
    await button.click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true)
    await expect(page.getByRole('button', { name: 'Exit full screen' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Exit full screen' }).click()
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true)
  })

  test('switching presets does not interrupt playback', async ({ page }) => {
    await startDemo(page)
    const started = (await engine(page)).lastStart[0].when
    for (const [name, id] of [
      ['Neon Energy', 'neon'],
      ['Harmonic Crystal', 'crystal'],
      ['Cosmic Symphony', 'cosmic'],
    ] as const) {
      const t0 = (await engine(page)).currentTime
      const radio = page.getByRole('radio', { name })
      await radio.click()
      await expect(radio).toHaveAttribute('aria-checked', 'true')
      await expect.poll(async () => (await probe<{ settings: { preset: string } }>(page, 'stores')).settings.preset).toBe(id)
      await page.waitForTimeout(600)
      const info = await engine(page)
      expect(info.state).toBe('playing')
      expect(info.lastStart[0].when, 'sources were not restarted').toBe(started)
      expect(info.currentTime).toBeGreaterThan(t0)
    }
  })

  test('settings change while the music keeps playing', async ({ page }) => {
    await startDemo(page)
    const started = (await engine(page)).lastStart[0].when
    await setRange(page, 'setting-particleDensity', 0.5)
    await setRange(page, 'setting-bloomIntensity', 2)
    await setRange(page, 'setting-sensitivity', 2)
    await page.getByLabel('Colour theme').selectOption('ember')
    await page.getByLabel('Scene complexity').selectOption('medium')
    const settings = (await probe<{ settings: Record<string, unknown> }>(page, 'stores')).settings
    expect(settings).toMatchObject({ particleDensity: 0.5, bloomIntensity: 2, sensitivity: 2, theme: 'ember', complexity: 'medium' })
    const info = await engine(page)
    expect(info.state).toBe('playing')
    expect(info.lastStart[0].when).toBe(started)
  })

  test('unsupported files get a clear message', async ({ page }) => {
    await page.getByTestId('file-input').first().setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') })
    await expect(page.getByTestId('toast')).toContainText('.txt files are not supported')
    await expect(page.getByTestId('live-region')).toContainText('.txt files are not supported')
    expect((await engine(page)).state).toBe('empty')
  })

  test('without the AI service a song plays as one combined visual', async ({ page }) => {
    await page.route('**/api/health', (route) => route.fulfill({ status: 503, body: 'offline' }))
    await page.getByTestId('file-input').first().setInputFiles({ name: 'tone.wav', mimeType: 'audio/wav', buffer: makeWav(2) })
    await expect(page.getByTestId('track-title')).toHaveText('tone')
    await expect(page.locator('[data-testid^="stem-row-"]')).toHaveCount(1)
    await expect(page.getByTestId('toast').filter({ hasText: 'not running' })).toBeVisible()
    const info = await engine(page)
    expect(info.stemCount).toBe(1)
    expect(info.duration).toBeCloseTo(2, 2)
  })

  test('changing songs releases the previous song', async ({ page }) => {
    await page.route('**/api/health', (route) => route.fulfill({ status: 503, body: 'offline' }))
    const snapshot = async () => {
      await page.waitForTimeout(2500)
      const perf = await probe<PerfInfo>(page, 'perf')
      const info = await engine(page)
      return { geometries: perf.renderer.geometries, textures: perf.renderer.textures, sources: info.activeSources, stems: info.stemCount }
    }
    // Fixed detail level, so geometry counts only change if something leaks.
    await page.getByRole('switch', { name: 'Adapt quality to frame rate' }).click()
    await startDemo(page)
    await snapshot()
    await startDemo(page)
    const first = await snapshot()
    const history = [first]
    for (let i = 0; i < 3; i++) {
      await page.getByTestId('file-input').first().setInputFiles({ name: `tone${i}.wav`, mimeType: 'audio/wav', buffer: makeWav(1) })
      await expect(page.getByTestId('track-title')).toHaveText(`tone${i}`)
      history.push(await snapshot())
      await startDemo(page)
      history.push(await snapshot())
    }
    test.info().annotations.push({ type: 'resources', description: JSON.stringify(history) })

    // Decoded audio of earlier songs is really freed: after garbage collection only
    // the six buffers of the current demo are still alive.
    const cdp = await page.context().newCDPSession(page)
    let live = Infinity
    for (let i = 0; i < 10 && live > 6; i++) {
      await cdp.send('HeapProfiler.collectGarbage')
      await page.waitForTimeout(300)
      live = (await engine(page)).liveBuffers ?? 0
    }
    test.info().annotations.push({ type: 'audio buffers', description: `live after GC: ${live} (8 songs loaded in total)` })
    expect(live).toBe(6)
    const last = history[history.length - 1]
    expect(last.stems).toBe(6)
    expect(last.sources).toBe(6)
    expect(last.geometries, 'GPU geometries do not pile up').toBeLessThanOrEqual(first.geometries + 2)
    expect(last.textures, 'GPU textures do not pile up').toBeLessThanOrEqual(first.textures + 2)
    expect(await probe<number>(page, 'loads')).toBeGreaterThanOrEqual(8)
  })

  test('controls have accessible names and states', async ({ page }) => {
    await startDemo(page, false)
    const timeline = page.getByRole('slider', { name: 'Playback position' })
    await expect(timeline).toHaveAttribute('aria-valuetext', /of 32 seconds/)
    await expect(page.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuetext', /%$/)
    for (const label of ['Vocals', 'Drums', 'Bass', 'Piano', 'Guitar', 'Strings']) {
      await expect(page.getByRole('button', { name: `Solo ${label}` })).toHaveAttribute('aria-pressed', 'false')
      await expect(page.getByRole('button', { name: `Mute ${label}` })).toHaveAttribute('aria-pressed', 'false')
    }
    // Constantly moving meters are hidden from assistive technology.
    const meters = page.locator('.meter')
    const count = await meters.count()
    for (let i = 0; i < count; i++) await expect(meters.nth(i)).toHaveAttribute('aria-hidden', 'true')
    await page.keyboard.press('?')
    await expect(page.getByRole('dialog', { name: /how music universe 3d works/i })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: /how music universe 3d works/i })).toBeHidden()
  })

  test('measures the frame rate and adapts quality', async ({ page }) => {
    await startDemo(page)
    await page.waitForTimeout(8000)
    const perf = await probe<PerfInfo>(page, 'perf')
    test.info().annotations.push({
      type: 'performance',
      description: `average ${perf.averageFps.toFixed(1)} fps, p95 frame ${perf.p95FrameMs.toFixed(1)} ms, quality ${perf.quality}, ${perf.renderer.calls} draw calls, ${perf.renderer.triangles} triangles, ${perf.renderer.points} points`,
    })
    console.log(`[perf] ${JSON.stringify({ ...perf, history: undefined })}`)
    expect(perf.samples).toBeGreaterThan(0)
    if (perf.averageFps < 30) expect(perf.quality, 'slow machines drop to a lighter quality level').not.toBe('high')
  })
})
