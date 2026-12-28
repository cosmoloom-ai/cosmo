import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { openShop, pageView, shop } from './browser_kit'
import { launch, type TestApp } from './harness'
import { item, outside, soon } from './menu_kit'

// What the browser offers beside going to a page: each thing once, as a person reaches it.

const MAC = process.platform === 'darwin'
const KEY = MAC ? 'meta' : 'control'
const panelOf = ({ page }: TestApp) => page.getByRole('region', { name: 'Browser' })
const more = async (t: TestApp, name: string): Promise<void> => {
  await panelOf(t).getByRole('button', { name: 'More', exact: true }).click()
  await item(t, name).click()
}
/** The menu of a page is the system's: what it would show, and a way to choose in it. */
async function pageMenu({ app }: TestApp): Promise<(name?: string) => Promise<string[]>> {
  await app.evaluate(({ Menu }) => {
    Menu.prototype.popup = function () { (globalThis as { shown?: Electron.Menu }).shown = this as Electron.Menu }
  })
  return (name) => app.evaluate((_, name) => {
    const { shown } = globalThis as { shown?: Electron.Menu }
    const items = shown?.items ?? []
    if (name) items.find(({ label }) => label === name)!.click()
    return items.filter(({ type }) => type !== 'separator').map(({ label, enabled }) => (enabled ? label : `(${label})`))
  }, name)
}
const rightClick = ({ app }: TestApp, x: number, y: number): Promise<void> => app.evaluate(({ BrowserWindow }, [x, y]) => {
  const [window] = BrowserWindow.getAllWindows()
  const view = window!.contentView.children.find((one) => 'webContents' in one && (one as Electron.WebContentsView).webContents !== window!.webContents && one.getVisible()) as Electron.WebContentsView
  for (const type of ['mouseDown', 'mouseUp'] as const) view.webContents.sendInputEvent({ type, x: x!, y: y!, button: 'right', clickCount: 1 })
}, [x, y])

it('goes back and forward, has tabs up to a limit, zooms, finds, and copies its address', async () => {
  await using t = await launch(shop())
  const { page } = t
  const done = await outside(t)
  const view = await openShop(t)
  const panel = panelOf(t)
  const heading = () => view.evaluate<string>('document.querySelector("h1").textContent').catch(() => '')
  await view.press('nav a[href="/about"]')
  await soon(heading).toBe('About us')
  await panel.getByRole('button', { name: /^Back/ }).click()
  await soon(heading).toBe('Your cart')
  await panel.getByRole('button', { name: /^Forward/ }).click()
  await soon(heading).toBe('About us')
  // The keys, from the page and from the panel around it.
  await (MAC ? view.key('[', ['meta']) : view.key('Left', ['alt']))
  await soon(heading).toBe('Your cart')
  await panel.getByRole('textbox', { name: 'Address' }).click()
  await page.keyboard.press(MAC ? 'Meta+BracketRight' : 'Alt+ArrowRight')
  await soon(heading).toBe('About us')

  await more(t, 'Copy address')
  await soon(() => t.copied()).toMatch(/^http:\/\/localhost:\d+\/about$/)
  await more(t, 'Open in your own browser')
  await soon(done).toContain(`link ${await t.copied()}`)
  await view.evaluate('void (window.mark = 1)')
  await more(t, 'Reload without cache')
  await soon(() => view.evaluate('typeof window.mark').catch(() => '')).toBe('undefined')
  await soon(heading).toBe('About us')
  await view.evaluate('void localStorage.setItem("cart", "2")')
  await more(t, 'Sign out and clear data')
  await soon(() => view.evaluate('localStorage.getItem("cart")').catch(() => '?')).toBe(null)
  // The page is loaded anew, and takes the keyboard once more.
  await page.waitForTimeout(500)

  await panel.getByRole('button', { name: 'Size and colours', exact: true }).click()
  await page.getByRole('button', { name: 'Larger' }).click()
  await page.getByText('110%').waitFor()
  await page.getByRole('button', { name: 'Smaller' }).click()
  await page.getByRole('button', { name: 'Smaller' }).click()
  await page.getByText('90%').waitFor()
  await t.shot('browser-look')
  await page.getByRole('button', { name: '90%' }).click()
  await page.getByText('100%').waitFor()
  await page.keyboard.press('Escape')

  await more(t, 'Find in the page')
  const find = panel.getByRole('textbox', { name: 'Find in the page' })
  await find.fill('mugs')
  await panel.getByText('1 of 1').waitFor()
  await find.fill('nowhere')
  await panel.getByText('Not found', { exact: true }).waitFor()
  await find.press('Escape')
  await find.waitFor({ state: 'detached' })

  const tabs = panel.getByRole('tab')
  await more(t, 'New tab')
  await soon(() => tabs.count()).toBe(2)
  for (let n = 2; n < 14; n++) {
    const button = panel.getByRole('button', { name: 'New tab' })
    if (!(await button.count()) || !(await button.isEnabled())) break
    await button.click()
    await page.waitForTimeout(60)
  }
  await soon(() => tabs.count()).toBe(12)
  await t.shot('browser-many-tabs')
  await tabs.nth(3).click({ button: 'middle' })
  await soon(() => tabs.count()).toBe(11)
  await tabs.first().click()
  await soon(heading).toBe('About us')
  await soon(async () => (await pageView(t).place()).visible).toBe(true)
  await pageView(t).key('w', [KEY])
  await soon(() => tabs.count()).toBe(10)
  expect(t.errors).toEqual([])
}, 60_000)

it('has a menu on the page and its links, asks before it opens another app, and shows a console', async () => {
  await using t = await launch(shop())
  const { page } = t
  const done = await outside(t)
  const view = await openShop(t)
  const panel = panelOf(t)
  const menu = await pageMenu(t)
  const at = (selector: string): Promise<[number, number]> => view.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)] })()`)
  await rightClick(t, ...(await at('nav a[href="/about"]')))
  await soon(() => menu()).toContain('Copy link')
  await menu('Copy link')
  await soon(() => t.copied()).toMatch(/\/about$/)
  await menu('Open link in new tab')
  await soon(() => panel.getByRole('tab').count()).toBe(2)
  await panel.getByRole('tab').first().click()
  await soon(async () => (await pageView(t).url()).endsWith('/')).toBe(true)
  await rightClick(t, ...(await at('input')))
  // In brackets when the clipboard of this computer is empty.
  await soon(async () => (await menu()).join()).toContain('Paste')
  await rightClick(t, ...(await at('h1')))
  await soon(async () => (await menu()).join()).not.toContain('Paste')
  expect(await menu()).toContain('(Back)')
  await menu('Point at something')
  await panel.getByRole('button', { name: 'Point at something', pressed: true }).waitFor()
  await pageView(t).key('Escape')
  await panel.getByRole('button', { name: 'Point at something', pressed: false }).waitFor()

  await view.evaluate('void (location.href = "mailto:shop@example.com")')
  await panel.getByText(/mailto:shop@example\.com/).waitFor()
  await t.shot('browser-other-app')
  await panel.getByRole('button', { name: 'Open', exact: true }).click()
  await soon(done).toContain('link mailto:shop@example.com')

  // A question with an answer of its own, and one that only tells.
  await view.evaluate('void setTimeout(() => (window.said = prompt("Your name?", "Ada")))')
  const ask = panel.getByRole('alertdialog', { name: 'Your name?' })
  await ask.getByRole('textbox').fill('Grace')
  await page.keyboard.press('Enter')
  await soon(() => view.evaluate('window.said')).toBe('Grace')
  await view.evaluate('void setTimeout(() => { alert("Saved."); window.said = "after" })')
  await panel.getByRole('alertdialog', { name: 'Saved.' }).waitFor()
  await page.keyboard.press('Escape')
  await soon(() => view.evaluate('window.said')).toBe('after')

  await panel.getByRole('button', { name: /^Console/ }).click()
  const log = panel.getByRole('log')
  await log.getByText('No price for Notebook').waitFor()
  await view.evaluate('for (let n = 0; n < 3; n++) console.log("the same")')
  await panel.getByRole('radio', { name: 'Everything' }).click()
  await log.getByText('the same').waitFor()
  await soon(() => log.locator('b').allInnerTexts()).toContain('3')
  await t.shot('browser-console-all')
  await panel.getByRole('button', { name: 'Clear', exact: true }).click()
  await log.getByText('the same').waitFor({ state: 'detached' })
  expect(fs.existsSync(path.join(t.home, 'Downloads/orders.csv'))).toBe(false)
  expect(t.errors).toEqual([])
}, 60_000)
