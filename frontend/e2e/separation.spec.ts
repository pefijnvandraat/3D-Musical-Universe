import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engine, expectAlignedStart, features, probe, setRange } from './helpers'

/**
 * Full flow with the real AI backend: upload a song, wait for Demucs, play the
 * separated stems. Needs the backend running and a song file:
 *
 *   $env:MU3D_E2E_SONG = 'C:\path\to\song.mp3'; npx playwright test e2e/separation.spec.ts
 */
const song = process.env.MU3D_E2E_SONG
const here = dirname(fileURLToPath(import.meta.url))
const screenshotDir = process.env.MU3D_SCREENSHOT_DIR

test.describe('AI separation of a real song', () => {
  test.skip(!song || !existsSync(song), 'Set MU3D_E2E_SONG to an audio file to run this test')
  test.setTimeout(30 * 60_000)

  test('upload, separate, play and control the separated instruments', async ({ page, request }) => {
    const health = await request.get('/api/health').catch(() => null)
    test.skip(!health || !health.ok(), 'The separation backend is not running')
    const healthBody = await health!.json()
    test.skip(!healthBody.demucs_available, 'Demucs is not installed on the backend')

    // Start from an empty cache entry for this song so the real separation runs.
    for (const t of await (await request.get('/api/tracks')).json()) {
      if (t.filename === basename(song!)) await request.delete(`/api/tracks/${t.id}`)
    }

    await page.goto('/')
    await expect(page.getByText(/AI separation ready/)).toBeVisible()
    const started = Date.now()
    await page.getByTestId('file-input').first().setInputFiles(song!)

    const overlay = page.getByTestId('processing-overlay')
    await expect(overlay.getByRole('heading', { name: 'Separating instruments with AI' })).toBeVisible({ timeout: 120_000 })
    const bar = overlay.getByRole('progressbar')
    const seen: number[] = []
    while (await overlay.getByRole('heading', { name: 'Separating instruments with AI' }).isVisible().catch(() => false)) {
      const v = Number(await bar.getAttribute('aria-valuenow').catch(() => null))
      if (Number.isFinite(v)) seen.push(v)
      await page.waitForTimeout(2000)
    }
    await expect(page.getByTestId('track-title')).not.toHaveText('No track loaded', { timeout: 300_000 })
    const elapsed = (Date.now() - started) / 1000

    const rows = page.locator('[data-testid^="stem-row-"]')
    const count = await rows.count()
    const stores = await probe<{ stems: { id: string; label: string }[]; player: { track: { detail: string } } }>(page, 'stores')
    const info = await engine(page)
    test.info().annotations.push(
      { type: 'separation', description: `${basename(song!)}: ${count} stems (${stores.stems.map((s) => s.id).join(', ')}) in ${elapsed.toFixed(0)} s end to end` },
      { type: 'progress', description: `progress values seen: ${seen.join(', ')}` },
    )
    console.log(`[separation] ${elapsed.toFixed(1)} s, stems=${stores.stems.map((s) => s.id).join(',')}, duration=${info.duration.toFixed(1)} s`)
    expect(count).toBeGreaterThanOrEqual(4)
    expect(seen.length).toBeGreaterThan(1)
    expect(seen[seen.length - 1]).toBeGreaterThan(seen[0])
    expect(stores.player.track.detail).toContain('AI separated')

    // Play from 60 s in, where a typical song has every part going.
    await page.getByTestId('play-button').click()
    await setRange(page, 'timeline', 60)
    await expect.poll(async () => (await engine(page)).state).toBe('playing')
    expectAlignedStart(await engine(page), 60)

    const samples: Record<string, number[]> = {}
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(500)
      const f = await features(page)
      for (const [id, s] of Object.entries(f.stems)) (samples[id] ??= []).push(s.level)
    }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    const levels = Object.fromEntries(Object.entries(samples).map(([id, xs]) => [id, Number(mean(xs).toFixed(3))]))
    test.info().annotations.push({ type: 'levels', description: JSON.stringify(levels) })
    console.log(`[levels] ${JSON.stringify(levels)}`)
    const active = Object.values(levels).filter((v) => v > 0.05)
    expect(active.length, 'several instruments are active at the same time').toBeGreaterThanOrEqual(3)
    // Each stem moves on its own: their level curves are not copies of each other.
    const ids = Object.keys(samples)
    let differentPairs = 0
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++)
        if (samples[ids[i]].some((v, k) => Math.abs(v - samples[ids[j]][k]) > 0.05)) differentPairs++
    expect(differentPairs).toBeGreaterThanOrEqual(ids.length - 1)

    await page.getByRole('button', { name: 'Solo Vocals' }).click()
    const gains = (await engine(page)).gainTargets
    expect(gains.vocals).toBe(1)
    expect(Object.entries(gains).filter(([id]) => id !== 'vocals').every(([, g]) => g === 0)).toBe(true)
    await page.getByRole('button', { name: 'Restore full mix' }).click()

    if (screenshotDir) {
      mkdirSync(resolve(here, '..', screenshotDir), { recursive: true })
      await page.getByRole('button', { name: /^Select Vocals/ }).click()
      await page.waitForTimeout(2500)
      await page.screenshot({ path: resolve(here, '..', screenshotDir, 'separated-song.png') })
    }

    // The same song again comes straight from the cache.
    const again = Date.now()
    await page.getByTestId('file-input').first().setInputFiles(song!)
    await expect(page.getByTestId('track-title')).toContainText(basename(song!).replace(/\.[^.]+$/, ''))
    await expect.poll(async () => (await probe<{ player: { track: { detail: string } } }>(page, 'stores')).player.track.detail, {
      timeout: 120_000,
    }).toContain('from cache')
    const cachedSeconds = (Date.now() - again) / 1000
    test.info().annotations.push({ type: 'cache', description: `second upload ready in ${cachedSeconds.toFixed(1)} s` })
    console.log(`[cache] ${cachedSeconds.toFixed(1)} s`)
    expect(cachedSeconds).toBeLessThan(60)
  })
})
