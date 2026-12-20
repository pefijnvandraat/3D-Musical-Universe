import { expect, type Page } from '@playwright/test'

export interface ScheduledStart {
  id: string
  when: number
  offset: number
}

export interface EngineInfo {
  state: string
  stemCount: number
  activeSources: number
  contextState: string
  currentTime: number
  duration: number
  lastStart: ScheduledStart[]
  gainTargets: Record<string, number>
}

export interface StemFeatures {
  level: number
  low: number
  mid: number
  high: number
  flux: number
  pulse: number
  onsetCount: number
  pitchHz: number | null
  activity: number
}

export async function probe<T>(page: Page, name: string): Promise<T> {
  return page.evaluate((n) => (window as unknown as { __MU3D__: { read: (k: string) => unknown } }).__MU3D__.read(n), name) as Promise<T>
}

export const engine = (page: Page) => probe<EngineInfo>(page, 'engine')
export const features = (page: Page) =>
  probe<{ stems: Record<string, StemFeatures>; global: Record<string, number> }>(page, 'features')

/** Audio clock and wall clock read in the same task, for drift measurements. */
export async function clocks(page: Page): Promise<{ audio: number; contextTime: number; wall: number }> {
  return page.evaluate(() => {
    const info = (window as unknown as { __MU3D__: { read: (k: string) => { currentTime: number } } }).__MU3D__.read('engine')
    return { audio: info.currentTime, contextTime: 0, wall: performance.now() / 1000 }
  })
}

export async function openApp(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /turn a song into a living galaxy/i })).toBeVisible()
  await page.waitForFunction(() => Boolean((window as unknown as { __MU3D__?: unknown }).__MU3D__))
}

export async function startDemo(page: Page, play = true): Promise<void> {
  await page.getByRole('button', { name: 'Demo signals', exact: true }).click()
  await expect(page.getByTestId('track-title')).toHaveText('Demo signals')
  await expect(page.locator('[data-testid^="stem-row-"]')).toHaveCount(6)
  if (play) {
    await page.getByTestId('play-button').click()
    await expect.poll(async () => (await engine(page)).state).toBe('playing')
  }
}

/** Asserts that every stem was started with one shared audio-clock time and offset. */
export function expectAlignedStart(info: EngineInfo, offset: number, tolerance = 0.02): void {
  expect(info.lastStart.length).toBe(info.stemCount)
  const whens = new Set(info.lastStart.map((s) => s.when))
  const offsets = new Set(info.lastStart.map((s) => s.offset))
  expect(whens.size, 'all stems share one start time').toBe(1)
  expect(offsets.size, 'all stems share one offset').toBe(1)
  expect(Math.abs(info.lastStart[0].offset - offset)).toBeLessThanOrEqual(tolerance)
}

export async function setRange(page: Page, testId: string, value: number): Promise<void> {
  await page.getByTestId(testId).evaluate((el, v) => {
    const input = el as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, String(v))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, value)
}
