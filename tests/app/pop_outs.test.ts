import fs from 'node:fs'
import path from 'node:path'
import type { Page as Window } from 'playwright'
import { expect, it } from 'vitest'
import type { Page } from '../../src/shared/page'
import { claude } from './agents'
import { launch, MOD, type TestApp, typeLine } from './harness'

const DIAGRAM = JSON.stringify({ version: 1, kind: 'freeform', title: 'Ideas', nodes: [{ id: 'a', type: 'box', label: 'Cart', position: { x: 0, y: 0 } }, { id: 'b', type: 'box', label: 'Orders', position: { x: 300, y: 0 } }], edges: [{ id: 'e', source: 'a', target: 'b', type: 'arrow' }] })
const PROJECTS = { shop: { 'src/cart.ts': 'export const total = 0\n', '.cosmo/diagrams/ideas.json': DIAGRAM } }
const AGENT = claude("heard(async (text) => { say('You said: ' + text); await endTurn() })")

const root = (t: TestApp): string => path.join(t.home, 'shop')
const picture = async (window: Window, name: string): Promise<void> => {
  if (process.env.COSMO_SHOTS) await window.screenshot({ path: path.join(process.env.COSMO_SHOTS, `${name}.png`) })
}
const call = (page: Window, name: string, ...args: unknown[]): Promise<unknown> => page.evaluate(async ([name, args]) => {
  const result = await window.cosmo.call(name, args)
  if ('error' in result) throw new Error(result.error.message)
  return result.ok
}, [name, args] as const)
const popOut = async (t: TestApp, page: Page): Promise<Window> => {
  const [window] = await Promise.all([t.app.waitForEvent('window'), call(t.page, 'popOuts.open', root(t), page)])
  return window
}
const windows = (t: TestApp): Promise<{ title: string; onTop: boolean; bounds: { x: number; y: number; width: number; height: number } }[]> =>
  t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((one) => one.webContents.getURL().includes('view=page')).map((one) => ({ title: one.getTitle(), onTop: one.isAlwaysOnTop(), bounds: one.getBounds() })))
const palette = async (page: Window, words: string): Promise<void> => {
  await page.keyboard.press(`${MOD}+k`)
  await page.getByRole('combobox').fill(words)
  await page.keyboard.press('Enter')
}

it('puts a task in a window of its own, with what was being written, and takes it back', async () => {
  await using t = await launch({ trusted: true, projects: PROJECTS, programs: { claude: AGENT } })
  const { page, app } = t
  await call(page, 'sessions.start', root(t), { title: 'Discount codes', prompt: 'Add discount codes.', placement: 'main' })
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Discount codes/ }).click()
  await page.getByText('You said: ').waitFor({ timeout: 20_000 })
  await page.getByRole('textbox', { name: 'Message to Claude Code' }).fill('And a test')

  const [window] = await Promise.all([app.waitForEvent('window'), palette(page, '>Open this page in its own')])
  const box = window.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.waitFor()
  expect(await box.inputValue()).toBe('And a test')
  await page.getByText('This task is in its own window').waitFor()
  await expect.poll(async () => (await windows(t))[0]?.title).toBe('Discount codes')
  await window.getByText('You said: ').waitFor()
  await picture(window, 'pop-task')
  await t.shot('pop-task-main')
  await t.shotOther('pop-task-main')

  // The talk goes on there, and what is written there is in the main window afterwards.
  await box.fill('Is it done?')
  await box.press('Enter')
  await window.getByText('You said: Is it done?').waitFor({ timeout: 10_000 })
  await box.fill('One more thing')

  // Over other windows, in the other theme and language, narrow.
  await window.getByRole('button', { name: 'Keep above other windows' }).click()
  await expect.poll(async () => (await windows(t))[0]?.onTop).toBe(true)
  await call(page, 'settings.set', { theme: 'light', locale: 'tr' })
  await window.getByRole('button', { name: 'Üstte tutmayı bırak' }).waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('view=page'))!.setSize(400, 560))
  await window.waitForTimeout(300)
  await picture(window, 'pop-task-small')
  await call(page, 'settings.set', { theme: 'dark', locale: 'en' })

  await page.getByRole('button', { name: 'Bring it back' }).click()
  await expect.poll(async () => (await windows(t)).length).toBe(0)
  await expect.poll(() => page.getByRole('textbox', { name: 'Message to Claude Code' }).inputValue()).toBe('One more thing')
  expect(t.errors).toEqual([])
})

it('comes back at the next start where it was, in the same size; what the user closed does not (U10)', async () => {
  const first = await launch({ trusted: true, projects: PROJECTS })
  const file = await popOut(first, { place: 'code', file: 'src/cart.ts' })
  await file.getByText('export const total').waitFor()
  await picture(file, 'pop-file')
  const diagram = await popOut(first, { place: 'design', view: 'diagrams', item: '.cosmo/diagrams/ideas.json' })
  await diagram.getByTestId('diagram-canvas').waitFor()
  await diagram.waitForTimeout(400)
  await picture(diagram, 'pop-diagram')
  await call(first.page, 'popOuts.stayOnTop', root(first), { place: 'code', file: 'src/cart.ts' }, true)
  const home = await popOut(first, { place: 'home', view: 'now' })
  await home.getByText('All quiet').waitFor()
  await picture(home, 'pop-home')
  await home.close()
  await first.app.evaluate(({ BrowserWindow }) => {
    const one = BrowserWindow.getAllWindows().find((one) => one.webContents.getURL().includes('cart.ts'))!
    one.setBounds({ x: 40, y: 60, width: 700, height: 500 })
  })
  // What is written in it is saved, also when Cosmo ends at that moment.
  await file.locator('.cm-content').click()
  await file.keyboard.press(`${MOD}+a`)
  await file.keyboard.type('export const total = 42')
  await first.quit()
  expect(fs.readFileSync(path.join(root(first), 'src/cart.ts'), 'utf8')).toContain('total = 42')
  const kept = (): object => (JSON.parse(fs.readFileSync(path.join(first.home, 'config/pop-outs.json'), 'utf8')) as { windows: { page: { file?: string }; bounds: object }[] }).windows.find(({ page }) => page.file === 'src/cart.ts')!.bounds
  const before = kept()

  await using t = await launch({ home: first.home })
  await expect.poll(async () => (await windows(t)).length, { timeout: 10_000 }).toBe(2)
  await expect.poll(async () => (await windows(t)).map(({ title }) => title).sort()).toEqual(expect.arrayContaining(['cart.ts']))
  const again = (await windows(t)).find(({ title }) => title === 'cart.ts')!
  // The windows of a Linux inside Windows are Windows' own: none stays above the others.
  if (!process.env.WSL_DISTRO_NAME) expect(again.onTop).toBe(true)
  // Windows makes it some points larger on a scaled screen, but not with every start (U10).
  if (process.platform === 'win32') expect(Math.max(Math.abs(again.bounds.width - 700), Math.abs(again.bounds.height - 500))).toBeLessThan(20)
  else expect(again.bounds).toMatchObject({ width: 700, height: 500 })
  await t.page.waitForTimeout(600)
  expect(kept()).toEqual(before)

  // It leads to the main window, and its file has a tab there once it is closed.
  await t.page.getByRole('navigation').getByRole('button', { name: 'Code', exact: true }).click()
  const one = t.app.windows().find((window) => window.url().includes('cart.ts'))!
  // The window is gone before the key is up again.
  await one.keyboard.press(`${MOD}+w`).catch(() => {})
  await expect.poll(async () => (await windows(t)).length).toBe(1)
  await t.page.getByRole('tab', { name: /cart\.ts/ }).waitFor()
  expect(t.errors).toEqual([])
})

it('has one terminal in a window, which goes with it', async () => {
  await using t = await launch({ trusted: true, projects: PROJECTS })
  const { page } = t
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await page.locator('[data-testid=terminal]').click({ button: 'right' })
  const [window] = await Promise.all([t.app.waitForEvent('window'), page.getByRole('menuitem', { name: 'Open in its own window' }).click()])
  await window.waitForSelector('[data-testid=terminal][data-ready]')
  await page.getByText('This terminal is in its own window').waitFor()
  await window.locator('[data-testid=terminal]').click()
  await typeLine(window, 'echo hello')
  await window.waitForTimeout(500)
  await picture(window, 'pop-terminal')
  await t.shot('pop-terminal-main')
  await window.keyboard.type('exit\n')
  await expect.poll(async () => (await windows(t)).length).toBe(0)
  expect(t.errors).toEqual([])
})
