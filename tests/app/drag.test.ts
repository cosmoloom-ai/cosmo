import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { launch, MOD, type TestApp } from './harness'

// Where the window can be taken to move it. No click of a test goes through the system, and styles only say what was meant, so
// Electron itself is asked: it writes down the region it uses, as an app that is not packaged, on macOS.

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-drag-'))
const LOG = path.join(folder, 'electron.log')
const ASKED = { ELECTRON_DEBUG_DRAGGABLE_REGIONS: '1', ELECTRON_ENABLE_LOGGING: 'file', ELECTRON_LOG_FILE: LOG }
beforeAll(() => void Object.assign(process.env, ASKED))
afterAll(() => {
  for (const name of Object.keys(ASKED)) delete process.env[name]
  fs.rmSync(folder, { recursive: true, force: true })
})

/** The bounds of all that moves the window, as `x,y widthxheight`; of the window that said something last. */
const taken = (): string | undefined => [...fs.readFileSync(LOG, 'utf8').matchAll(/hit-test region computed in .*?bounds (\S+ \S+)/g)].at(-1)?.[1]
const NOTHING = '0,0 0x0'
/** The whole width of the window, and the head of the page with the gap above it. */
const TOP = '0,0 1440x60'

const over = ({ page }: TestApp, css: string): Promise<unknown> => page.locator('dialog').evaluate((dialog, css) => (dialog.style.cssText += css), css)

it.skipIf(process.platform !== 'darwin' || process.env.COSMO_PACKAGED)('moves the window by its top, whatever lies over it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } } })
  const { page } = t
  await page.getByTestId('new-task').waitFor()
  await expect.poll(taken).toBe(TOP)

  await page.getByTestId('project').click()
  await page.getByRole('menu').waitFor()
  await page.waitForTimeout(300)
  expect(taken(), 'with a menu').toBe(TOP)
  await page.keyboard.press('Escape')

  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByRole('dialog').waitFor()
  await page.waitForTimeout(300)
  expect(taken(), 'with a dialog').toBe(TOP)
  // What the dialog covers is its own: its buttons take their clicks there.
  await over(t, '; position: fixed; inset: 0; margin: 0; width: 100vw; max-width: none; height: 100vh; max-height: none')
  await expect.poll(taken).toBe(NOTHING)
  await page.keyboard.press('Escape')
  await expect.poll(taken).toBe(TOP)
  expect(t.errors).toEqual([])
})

it.skipIf(process.platform !== 'darwin' || process.env.COSMO_PACKAGED)('moves the window by the same strip on every page, also after the page has slid in', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } } })
  const { page } = t
  await page.getByTestId('new-task').waitFor()
  for (const place of ['design', 'code', 'terminals', 'git', 'home', 'terminals']) {
    await page.getByTestId(`place-${place}`).click()
    await page.waitForTimeout(500)
    await expect.poll(taken, { message: place }).toBe(TOP)
  }
  expect(t.errors).toEqual([])
})

it.skipIf(process.platform !== 'darwin' || process.env.COSMO_PACKAGED)('moves the window by all of the strip where the system has its buttons (U14)', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } } })
  const { page } = t
  await page.getByTestId('new-task').waitFor()
  // As on Windows and Linux: the strip, and the head of the page below it.
  await page.evaluate(() => document.documentElement.style.setProperty('--strip', '36px'))
  await expect.poll(taken).toBe('0,0 1440x88')
  expect(t.errors).toEqual([])
})

it.skipIf(process.platform !== 'darwin' || process.env.COSMO_PACKAGED)('moves the window also without a project', async () => {
  await using t = await launch()
  await t.page.getByRole('main').waitFor()
  await expect.poll(taken).toMatch(/^0,0 1440x/)
})
