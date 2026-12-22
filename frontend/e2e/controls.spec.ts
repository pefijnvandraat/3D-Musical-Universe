import { expect, test, type Page } from '@playwright/test'
import { engine, openApp, probe, startDemo } from './helpers'
import { installFakeInputs, live, mic, startLiveFromWelcome } from './fakeInputs'

/** Collapsing the controls: the part below the Spectrum chart, and all controls at once. */

interface SpectrumInfo {
  history: { slices: number; clears: number }
  waterfall: { front: [number, number, number, number] } | null
}

const spectrum = (page: Page) => probe<SpectrumInfo>(page, 'spectrum')
const viewButton = (page: Page, name: 'Universe' | 'Soundstage' | 'Spectrum') =>
  page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true })
const height = async (page: Page) => (await page.getByTestId('spectrum-canvas').boundingBox())!.height

test.describe('Collapsing controls', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/health', (route) => route.fulfill({ status: 503, body: 'offline' }))
  })

  test('the part below the Spectrum chart folds away in 3D and Flat, and the chart takes its space', async ({ page }) => {
    await openApp(page)
    await viewButton(page, 'Spectrum').click()
    await startDemo(page)
    const toggle = page.getByTestId('spectrum-details-toggle')
    const details = page.getByTestId('spectrum-details')
    await expect.poll(async () => (await spectrum(page)).history.slices, { timeout: 20_000 }).toBeGreaterThan(20)
    const before = await spectrum(page)
    const started = (await engine(page)).lastStart
    const open = await height(page)
    await expect(toggle).toHaveText('Legend, readings and octave table')

    await toggle.click()
    await expect(details).not.toHaveAttribute('open')
    for (const id of ['spectrum-layers', 'spectrum-readout', 'spectrum-inspect', 'spectrum-bands']) {
      await expect(page.getByTestId(id)).toBeHidden()
    }
    await expect.poll(() => height(page)).toBeGreaterThan(open + 150)
    // The chart is drawn at its new size: the newest spectrum moves down with the taller chart.
    await expect.poll(async () => (await spectrum(page)).waterfall!.front[1]).toBeGreaterThan(before.waterfall!.front[1] + 80)
    // The history keeps growing and the sound is not touched.
    const folded = await spectrum(page)
    expect(folded.history.clears).toBe(before.history.clears)
    expect(folded.history.slices).toBeGreaterThanOrEqual(before.history.slices)
    expect((await engine(page)).state).toBe('playing')
    expect((await engine(page)).lastStart).toEqual(started)

    // Flat keeps the choice, and the keyboard opens it again without pausing.
    await page.getByRole('button', { name: 'Flat', exact: true }).click()
    await expect(toggle).toHaveText('Readings and octave table')
    await expect(details).not.toHaveAttribute('open')
    await expect.poll(() => height(page)).toBeGreaterThan(open + 150)
    const foldedFlat = await height(page)
    await toggle.focus()
    await page.keyboard.press('Space')
    await expect(details).toHaveAttribute('open')
    await expect(page.getByTestId('spectrum-inspect')).toBeVisible()
    await expect(page.getByTestId('spectrum-readout')).toBeVisible()
    await expect.poll(() => height(page)).toBeLessThan(foldedFlat - 80)
    expect((await engine(page)).state).toBe('playing')
  })

  test('Hide controls clears every view and keeps every choice; Show controls or C brings them back', async ({ page }) => {
    await openApp(page)
    await startDemo(page)
    const started = (await engine(page)).lastStart
    const hide = page.getByTestId('controls-hide')
    const show = page.getByTestId('controls-show')
    // An earlier choice that must survive: the instruments panel closed, the settings panel open.
    await page.getByRole('button', { name: 'Hide instruments panel' }).click()
    await expect(page.locator('#right-panel')).toBeVisible()

    await hide.click()
    for (const id of ['view-switch', 'play-button', 'timeline']) await expect(page.getByTestId(id)).toBeHidden()
    await expect(page.getByRole('button', { name: 'Show instruments panel' })).toBeHidden()
    await expect(page.locator('#right-panel')).toBeHidden()
    await expect(show).toBeFocused()
    await expect(show).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('live-region')).toHaveText(/Controls hidden/)
    await page.keyboard.press('Enter')
    await expect(hide).toBeFocused()
    await expect(page.getByRole('button', { name: 'Show instruments panel' })).toBeVisible()
    await expect(page.locator('#left-panel')).toBeHidden()
    await expect(page.locator('#right-panel')).toBeVisible()
    expect((await engine(page)).state).toBe('playing')
    expect((await engine(page)).lastStart).toEqual(started)

    // C from the page leaves focus where it was, so Space still plays and pauses; V still changes view.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('c')
    await expect(show).toBeVisible()
    await page.keyboard.press('Space')
    await expect.poll(async () => (await engine(page)).state).toBe('paused')
    await page.keyboard.press('Space')
    await expect.poll(async () => (await engine(page)).state).toBe('playing')

    // Dialogs still open over the hidden controls, and closing one leaves the controls hidden.
    const help = page.getByRole('dialog', { name: /how music universe 3d works/i })
    await page.keyboard.press('?')
    await expect(help).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(help).toBeHidden()
    await expect(show).toBeVisible()
    await expect(page.getByTestId('play-button')).toBeHidden()
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

    // The Soundstage camera moves closer into the space the controls leave free.
    await page.keyboard.press('c')
    await page.keyboard.press('v')
    await expect(page.getByTestId('soundstage-legend')).toBeVisible()
    const camera = () => probe<{ distance: number; animating: boolean }>(page, 'camera')
    await expect.poll(async () => (await camera()).animating, { timeout: 30_000 }).toBe(false)
    const framed = (await camera()).distance
    await page.keyboard.press('c')
    await expect(page.getByTestId('soundstage-legend')).toBeHidden()
    await expect.poll(async () => (await camera()).distance, { timeout: 30_000 }).toBeLessThan(framed * 0.95)
    await page.keyboard.press('v')

    // The Spectrum chart fills the window, with its history intact when the controls come back.
    const canvas = page.getByTestId('spectrum-canvas')
    await expect.poll(async () => (await canvas.boundingBox())!).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
    await expect.poll(async () => (await spectrum(page)).history.slices, { timeout: 20_000 }).toBeGreaterThan(20)
    const full = await spectrum(page)
    await page.keyboard.press('c')
    await expect(page.getByTestId('spectrum-readout')).toBeVisible()
    await expect.poll(async () => (await canvas.boundingBox())!.width).toBeLessThan(1200)
    const back = await spectrum(page)
    expect(back.history.clears).toBe(full.history.clears)
    expect(back.history.slices).toBeGreaterThanOrEqual(full.history.slices)

    // A phone held upright: the chart fills the screen and Show controls stays easy to reach.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.keyboard.press('c')
    await expect.poll(async () => (await canvas.boundingBox())!).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    await expect(show).toBeInViewport({ ratio: 1 })
    expect((await show.boundingBox())!.height).toBeGreaterThanOrEqual(24)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)
    await show.click()
    await expect(page.getByTestId('spectrum-source')).toBeVisible()
    await expect(page.getByTestId('play-button')).toBeInViewport()
  })

  test('during live input, hidden controls keep the live status and Stop at hand', async ({ page }) => {
    await installFakeInputs(page)
    await openApp(page)
    await startLiveFromWelcome(page)
    await page.getByTestId('controls-hide').click()
    await expect(page.getByTestId('live-transport')).toBeHidden()
    const status = page.getByRole('group', { name: 'Live input' })
    await expect(status).toContainText('LIVE')
    expect((await live(page)).status).toBe('live')
    await status.getByRole('button', { name: 'Stop live input' }).click()
    await expect.poll(async () => (await live(page)).status).not.toBe('live')
    await expect.poll(() => mic<number>(page, 'liveTracks')).toBe(0)
    await expect(status).toHaveCount(0)
    await expect(page.getByTestId('controls-show')).toBeFocused()
  })
})
