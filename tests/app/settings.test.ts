import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { beforeAll, expect, it, vi } from 'vitest'
import type { SECTIONS } from '../../src/renderer/features/settings/sections'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { writeUsage } from './records'

const PAGES = ['general', 'appearance', 'notifications', 'shortcuts', 'usage', 'terminal', 'editor', 'voice', 'project', 'about']
/** Rows that only an installed Cosmo has. */
const PACKAGED = new Set(['settings.start_at_login'])
const prefs = ({ home }: TestApp) => JSON.parse(fs.readFileSync(path.join(home, 'config/app.json'), 'utf8'))

let sections: typeof SECTIONS
beforeAll(async () => {
  vi.stubGlobal('window', { cosmo: { platform: process.platform } })
  sections = (await import('../../src/renderer/features/settings/sections')).SECTIONS
})

async function openSettings(page: Page, section?: string): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-search').waitFor()
  if (section) await page.getByTestId(`settings-${section}`).click()
}
const dialog = (page: Page) => page.locator('dialog', { has: page.getByTestId('settings-search') })
const row = (page: Page, name: string) => page.locator(`[data-setting="${name}"]`)

it.for([['dark', 'en', 1440, 900], ['light', 'tr', 1000, 680]] as const)('has the rows its search promises on every page: %s, %s, %i × %i', async ([theme, locale, width, height]) => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false, theme, locale }, size: [width, height], programs: { claude: 'process.exit(1)' } })
  const { page } = t
  writeUsage(t.home, 40)
  await openSettings(page)
  for (const name of PAGES) {
    await page.getByTestId(`settings-${name}`).click()
    const { rows } = sections.find(({ id }) => id === name)!
    // All of them are drawn once the last one is: some wait for what the main process says.
    await expect.poll(() => page.locator('[data-setting]').evaluateAll((found) => [...new Set(found.map((one) => (one as HTMLElement).dataset.setting))].sort()), { message: name, timeout: 5000 }).toEqual([...new Set(rows)].filter((one) => !PACKAGED.has(one)).sort())
    if (name === 'terminal') await page.getByText(/Finding installed fonts|yazı tipleri aranıyor/).waitFor({ state: 'detached' })
    await t.shot(`settings-${name}-${theme}-${locale}`)
    const scroller = page.locator('[data-setting]').first().locator('xpath=ancestor::div[contains(@class,"scroll")]')
    // Nothing is wider than its page, and no text is only its key.
    expect(await scroller.evaluate((box) => box.scrollWidth - box.clientWidth), name).toBe(0)
    expect.soft((await scroller.innerText()).match(/^[a-z_]+\.[a-z_0-9]+$/m), name).toBeNull()
    if (await scroller.evaluate((box) => box.scrollHeight - box.clientHeight)) {
      await scroller.evaluate((box) => box.scrollTo(0, box.scrollHeight))
      await t.shot(`settings-${name}-${theme}-${locale}-end`)
    }
  }
  expect(t.errors).toEqual([])
})

it('finds a setting by its words in either language, and shows it', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  await openSettings(page)
  const search = page.getByTestId('settings-search').locator('visible=true')
  await page.keyboard.type('scroll speed')
  await expect.poll(() => page.getByTestId('settings-hit').allInnerTexts()).toEqual(['Scroll speed\nTerminal'])
  await page.keyboard.press('Enter')
  await row(page, 'tset.scroll_speed').and(page.locator('[data-found]')).waitFor()
  // The keyboard is on the control that was looked for.
  await page.keyboard.press('ArrowUp')
  await row(page, 'tset.scroll_speed').getByText('1.25×').waitFor()

  await search.fill('nothing like this')
  await page.getByText('No setting').or(page.getByText('Nothing')).first().waitFor()
  await t.shot('settings-no-match')
  // Escape empties the search first, then closes.
  await search.press('Escape')
  await page.getByTestId('settings-general').waitFor()
  await search.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  // It opens where it was left, and its keys work again.
  await page.keyboard.press(`${MOD}+Comma`)
  await row(page, 'tset.theme').waitFor()
  expect(t.errors).toEqual([])
})

it('closes one thing at a time with Escape, and stays when the press is beside it', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, size: [1000, 680] })
  const { page } = t
  await openSettings(page, 'terminal')
  await page.mouse.click(8, 300)
  const trigger = row(page, 'tset.theme').getByRole('button', { name: 'Theme' })
  await trigger.click()
  const menu = page.locator('[popover=auto]:popover-open')
  const [below, list] = [await trigger.boundingBox(), await menu.boundingBox()]
  // The menu never covers its button, and ends inside the window.
  expect(list!.y >= below!.y + below!.height || list!.y + list!.height <= below!.y).toBe(true)
  expect(list!.y + list!.height).toBeLessThanOrEqual(680)
  await t.shot('settings-terminal-menu')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'detached' })
  await dialog(page).waitFor()
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  // The keyboard goes back to where it was.
  const gear = page.getByRole('button', { name: /^Settings/ })
  await gear.focus()
  await page.keyboard.press('Enter')
  await dialog(page).waitFor()
  await page.keyboard.press('Escape')
  await dialog(page).waitFor({ state: 'detached' })
  await expect.poll(() => gear.evaluate((button) => button === document.activeElement)).toBe(true)
  expect(t.errors).toEqual([])
})

it('keeps its size, and gets its own back with a double click', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  await openSettings(page)
  const frame = page.getByTestId('settings-corner').locator('xpath=..')
  const size = async () => frame.evaluate((box) => [(box as HTMLElement).offsetWidth, (box as HTMLElement).offsetHeight])
  expect(await size()).toEqual([980, 700])
  const corner = page.getByTestId('settings-corner')
  const { x, y, width, height } = (await corner.boundingBox())!
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width / 2 + 60, y + height / 2 - 40, { steps: 4 })
  await page.mouse.up()
  await expect.poll(size).toEqual([1100, 620])
  await expect.poll(() => prefs(t).settings_size).toEqual([1100, 620])
  await page.keyboard.press('Escape')
  await openSettings(page)
  expect(await size()).toEqual([1100, 620])
  // It never leaves a smaller window.
  await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 640))
  await expect.poll(async () => (await size())[0]).toBeLessThanOrEqual(1000)
  await corner.dblclick()
  await expect.poll(() => prefs(t).settings_size ?? null).toBeNull()
  expect(t.errors).toEqual([])
})

it('changes the language of what is already on screen', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  await openSettings(page, 'general')
  await row(page, 'settings.language').getByRole('button').click()
  await page.getByRole('menuitemradio', { name: 'Türkçe' }).or(page.getByRole('option', { name: 'Türkçe' })).or(page.getByRole('menuitem', { name: 'Türkçe' })).first().click()
  await page.getByTestId('settings-shortcuts').getByText('Kısayollar').waitFor()
  await page.getByText('Dil', { exact: true }).waitFor()
  expect(t.errors).toEqual([])
})

it('stops all agents only after it asked, and only when some run', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, programs: { claude: claude(`heard(() => say('Working on it.'))`) } })
  const { page } = t
  await openSettings(page, 'general')
  const running = row(page, 'settings.running')
  await running.getByText('No agents').waitFor()
  expect(await running.getByRole('button').count()).toBe(0)
  await page.evaluate(async (root) => {
    for (const title of ['One', 'Two']) await window.cosmo.call('sessions.start', [root, { title, prompt: 'Go', placement: 'main' }])
  }, path.join(t.home, 'shop'))
  await running.getByText('2 agents').waitFor({ timeout: 20_000 })
  await running.getByRole('button').click()
  const question = page.locator('dialog[data-question]')
  await question.getByText('Stop 2 agents?').waitFor()
  await t.shot('settings-stop')
  await page.keyboard.press('Escape')
  await question.waitFor({ state: 'detached' })
  await running.getByText('2 agents').waitFor()
  await running.getByRole('button').click()
  await question.getByRole('button', { name: 'Stop 2 agents' }).click()
  await running.getByText('No agents').waitFor({ timeout: 20_000 })
  expect(t.errors).toEqual([])
})

it('hears the commands of the window while the settings are open', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, config: { theme: 'dark' } })
  const { page } = t
  await openSettings(page)
  await page.keyboard.press('Control+Shift+L')
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.mode)).toBe('light')
  // Only macOS has a key to quit.
  if (process.platform !== 'darwin') return
  const closed = t.app.waitForEvent('close', { timeout: 5000 })
  // The window is gone before the key is up.
  await Promise.all([closed, page.keyboard.press(`${MOD}+Q`).catch(() => {})])
})

it('keeps the computer awake as long as it is told to', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page } = t
  const blocked = () => t.app.evaluate(({ powerSaveBlocker }) => [0, 1, 2, 3].some((id) => powerSaveBlocker.isStarted(id)))
  await openSettings(page, 'general')
  expect(await blocked()).toBe(false)
  await row(page, 'settings.keep_awake').getByText('On', { exact: true }).click()
  await expect.poll(blocked).toBe(true)
  await row(page, 'settings.keep_awake').getByText('Off', { exact: true }).click()
  await expect.poll(blocked).toBe(false)

  await page.getByTestId('settings-notifications').click()
  // The volume is saved when the hand lets go; the sound itself is heard at once.
  await row(page, 'notify.volume').getByRole('slider').focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => prefs(t).notices?.volume).toBe(95)
  await row(page, 'notify.sound_done').getByRole('button').last().click()
  await page.waitForTimeout(300)
  expect(await page.getByRole('alert').count()).toBe(0)
  expect(t.errors).toEqual([])
})
