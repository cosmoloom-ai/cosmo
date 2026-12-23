import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { goTo, openShop, pageView, SHOP, shop, shotBoth, start } from './browser_kit'
import { repository } from './git_tools'
import { launch, MOD } from './harness'

it('opens on the page the task serves, and goes where the user goes', async () => {
  await using t = await launch(shop())
  const { page } = t
  const view = await openShop(t)
  const panel = page.getByRole('region', { name: 'Browser' })
  const address = panel.getByRole('textbox', { name: 'Address' })
  await expect.poll(() => address.inputValue()).toMatch(/^localhost:\d+$/)
  const site = await address.inputValue()

  // The page lies exactly over its place.
  const stage = (await page.getByTestId('browser-stage').boundingBox())!
  expect(await view.place()).toEqual({ x: Math.round(stage.x), y: Math.round(stage.y), width: Math.round(stage.width), height: Math.round(stage.height), visible: true })
  await shotBoth(t, 'browser')

  // A page opens no window by itself.
  const tabs = panel.getByRole('tab')
  await view.evaluate('void setTimeout(() => window.open("/about"), 0)')
  await page.waitForTimeout(200)
  expect(await tabs.count()).toBe(0)

  // A link, and back again; the address follows, but not while somebody writes there.
  await view.press('nav a:nth-child(2)')
  await expect.poll(() => address.inputValue()).toBe(`${site}/about`)
  await panel.getByRole('button', { name: /^Back/ }).click()
  await expect.poll(() => address.inputValue()).toBe(site)
  await address.click()
  await address.fill(`${site}/about`)
  await view.evaluate('history.pushState({}, "", "/elsewhere")')
  await page.waitForTimeout(150)
  expect(await address.inputValue()).toBe(`${site}/about`)
  await address.press('Enter')
  await expect.poll(() => view.evaluate('document.querySelector("h1").textContent')).toBe('About us')
  await panel.getByRole('button', { name: /^Back/ }).click()
  await panel.getByRole('button', { name: /^Back/ }).click()
  await expect.poll(() => address.inputValue()).toBe(site)

  // A window the page opens after the user pressed something is a tab.
  await view.press('nav a:nth-child(3)')
  await expect.poll(() => tabs.allTextContents()).toEqual(['Your cart', 'About us'])
  await shotBoth(t, 'browser-tabs')
  await panel.getByRole('button', { name: 'Close tab' }).last().click()
  await expect.poll(() => tabs.count()).toBe(0)
  await expect.poll(() => view.evaluate('document.querySelector("h1").textContent')).toBe('Your cart')

  // Its errors, and handing them to the agent.
  await panel.getByRole('button', { name: /Console: \d+ error/ }).click()
  await panel.getByText('No price for Notebook').first().waitFor()
  await panel.getByText(/\/api\/missing/).first().waitFor()
  await page.waitForTimeout(200)
  await shotBoth(t, 'browser-console')
  await panel.getByRole('button', { name: 'Add errors to message' }).click()
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await page.getByText(/error\(s\)|errors? of the page/).first().waitFor()
  await box.press('Enter')
  await page.getByRole('log').getByText(/Heard: .*No price for Notebook/s).waitFor()
  expect(t.errors).toEqual([])
}, 60_000)

it('what a page asks waits for the user: a question, a download, another program', async () => {
  await using t = await launch(shop())
  const { page } = t
  const view = await openShop(t)
  const panel = page.getByRole('region', { name: 'Browser' })
  await view.press('#ask')
  const dialog = panel.getByRole('alertdialog', { name: 'Empty the cart?' })
  await dialog.waitFor()
  await page.waitForTimeout(200)
  await shotBoth(t, 'browser-confirm')
  await page.keyboard.press('Enter')
  await expect.poll(() => view.evaluate('document.querySelector("#note").textContent')).toBe('The cart is empty')
  await dialog.waitFor({ state: 'detached' })
  await view.press('#ask')
  await dialog.waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect.poll(() => view.evaluate('document.querySelector("#note").textContent')).toBe('Nothing happened')

  await view.press('#csv')
  await panel.getByText('Save orders.csv?').waitFor()
  await page.waitForTimeout(200)
  await shotBoth(t, 'browser-download')
  expect(fs.existsSync(path.join(t.home, 'Downloads/orders.csv'))).toBe(false)
  await panel.getByRole('button', { name: 'Save to Downloads' }).click()
  await page.getByText('Saved to Downloads: orders.csv').waitFor()
  await expect.poll(() => fs.readFileSync(path.join(t.home, 'Downloads/orders.csv'), 'utf8')).toBe('a,b')
  // The page is still the one before, with its errors.
  await panel.getByRole('button', { name: /Console: 2 errors/ }).waitFor()
  await page.waitForTimeout(300)
  await shotBoth(t, 'browser-toast')

  // Nothing of this computer, no camera without a yes, no other program without one.
  await view.evaluate('void (location.href = "file:///etc/hosts")').catch(() => {})
  await view.evaluate('window.answer = "?"; void navigator.mediaDevices.getUserMedia({ audio: true }).catch((e) => (window.answer = e.name))')
  await panel.getByText(/wants to use your camera or microphone/).waitFor()
  await panel.getByRole('button', { name: "Don't allow" }).click()
  await expect.poll(() => view.evaluate('window.answer')).toBe('NotAllowedError')
  expect(await view.evaluate('typeof require + typeof process + typeof window.cosmo')).toBe('undefinedundefinedundefined')
  expect(await view.url()).toMatch(/^http:\/\/localhost/)
}, 60_000)

it('makes room for what lies over it, leaves the app its shortcuts, and stays as it is while another task is on screen', async () => {
  await using t = await launch(shop('', { prepare: (home: string) => repository(path.join(home, 'shop')) }))
  const { page } = t
  const view = await openShop(t)
  const panel = page.getByRole('region', { name: 'Browser' })
  await view.evaluate('scrollTo(0, 120)')

  // A menu over the page: the page goes, a picture of it stays.
  await panel.getByRole('button', { name: 'Size and colours' }).click()
  await page.getByRole('menuitemradio', { name: /Phone/ }).or(page.getByRole('menuitem', { name: /Phone/ })).first().waitFor()
  await expect.poll(async () => (await view.place()).visible).toBe(false)
  await page.waitForTimeout(250)
  await t.shot('browser-menu')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await view.place()).visible).toBe(true)

  // Shortcuts of the app win in the page as well, its own keys stay the page's.
  await view.press('input')
  for (const letter of 'ab') await view.key(letter)
  await expect.poll(() => view.evaluate('document.querySelector("input").value')).toBe('ab')
  const meta = MOD === 'Meta' ? 'meta' : 'control'
  await view.key('k', [meta])
  await page.getByRole('dialog').first().waitFor()
  await expect.poll(async () => (await view.place()).visible).toBe(false)
  await page.waitForTimeout(250)
  await t.shot('browser-palette')
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await view.place()).visible).toBe(true)
  await view.key('l', [meta])
  await expect.poll(() => panel.getByRole('textbox', { name: 'Address' }).evaluate((field) => field === document.activeElement && document.hasFocus())).toBe(true)
  await page.keyboard.press('Escape')

  // Find.
  await view.press('h1')
  await view.key('f', [meta])
  await panel.getByRole('textbox', { name: 'Find in the page' }).fill('notebook')
  await panel.getByText('1 of 1').waitFor()
  await page.waitForTimeout(200)
  await shotBoth(t, 'browser-find')
  await page.keyboard.press('Escape')

  // Another task and back: the same page, not loaded again.
  await view.evaluate('window.kept = 7')
  const at = await view.evaluate<number>('scrollY')
  // The bar of the search above it has gone.
  await page.waitForTimeout(400)
  const place = await view.place()
  await start(t, 'Another one', 'Say hello', 'worktree')
  await goTo(t, 'Another one')
  await expect.poll(async () => (await view.place()).visible).toBe(false)
  await page.getByText(/Heard: /).waitFor({ timeout: 20_000 })
  await goTo(t, 'Cart page')
  await expect.poll(async () => (await view.place()).visible).toBe(true)
  expect(await view.evaluate('[window.kept, window.loads, scrollY]')).toEqual([7, 1, at])
  // The task slides in; what lies over the window is where the task comes to rest.
  await page.waitForTimeout(400)
  expect(await view.place()).toEqual(place)
  expect(t.errors).toEqual([])
}, 60_000)

it('shows the page as on a phone, dark, and larger', async () => {
  await using t = await launch(shop())
  const { page } = t
  const view = await openShop(t)
  const panel = page.getByRole('region', { name: 'Browser' })
  const look = async (name: RegExp | string): Promise<void> => {
    await panel.getByRole('button', { name: 'Size and colours' }).click()
    await page.getByRole('menuitemradio', { name }).or(page.getByRole('menuitem', { name })).first().click()
    if (await page.getByRole('menu').count()) await page.keyboard.press('Escape')
    await expect.poll(async () => (await view.place()).visible).toBe(true)
  }
  await look(/^Phone/)
  await expect.poll(() => view.evaluate('innerWidth')).toBe(390)
  await look('Light')
  await expect.poll(() => view.evaluate('matchMedia("(prefers-color-scheme: light)").matches')).toBe(true)
  await page.waitForTimeout(200)
  await shotBoth(t, 'browser-phone')
  await look(/^Tablet/)
  await look('Dark')
  await expect.poll(() => view.evaluate('[innerWidth, matchMedia("(prefers-color-scheme: dark)").matches]')).toEqual([820, true])
  // Pressed where it is seen, although it is shown smaller.
  const { width } = await view.place()
  expect(width).toBeLessThan(820)
  await page.waitForTimeout(200)
  await shotBoth(t, 'browser-tablet')
  await look(/^Full width/)
  const usual = await view.evaluate<number>('innerWidth')
  await view.key('=', [MOD === 'Meta' ? 'meta' : 'control'])
  await panel.getByRole('button', { name: 'Size and colours' }).click()
  await page.getByText('110%').waitFor()
  await page.keyboard.press('Escape')
  await expect.poll(() => view.evaluate<number>('innerWidth')).toBeLessThan(usual)
}, 60_000)

it('opens a link to a page of this computer beside the talk', async () => {
  await using t = await launch(shop("say('See http://localhost:' + (await serve()) + '/about')"))
  await start(t, 'Link', 'Show me the page')
  await goTo(t, 'Link')
  await t.page.getByRole('link', { name: /localhost/ }).click()
  const view = pageView(t)
  await expect.poll(() => view.evaluate('document.querySelector("h1")?.textContent').catch(() => null)).toBe('About us')
  expect(t.errors).toEqual([])
})

it('says what to do where nothing is served, starts the project, and opens the page as soon as it answers', async () => {
  const given = shop()
  await using t = await launch({
    ...given, projects: { shop: { 'package.json': JSON.stringify({ scripts: { dev: 'node server.cjs' } }), 'server.cjs': `${SHOP}\nserve()`, 'src/cart.tsx': '' } },
    programs: { ...given.programs, npm: "require('child_process').spawn('node', ['server.cjs'], { stdio: 'inherit' })" }
  })
  const { page } = t
  await start(t, 'Empty', 'Say hello')
  await goTo(t, 'Empty')
  await page.getByText(/Heard: /).waitFor({ timeout: 20_000 })
  await page.keyboard.press(`${MOD}+Shift+B`)
  const panel = page.getByRole('region', { name: 'Browser' })
  await panel.getByText('No page is open').waitFor()
  await page.waitForTimeout(200)
  await t.shot('browser-empty')
  await t.shotOther('browser-empty')
  await panel.getByRole('button', { name: 'Start npm run dev' }).click()
  await panel.getByText('Waiting for npm run dev').waitFor()
  await t.shot('browser-starting')
  const address = panel.getByRole('textbox', { name: 'Address' })
  const view = pageView(t)
  await expect.poll(() => address.inputValue(), { timeout: 15_000 }).toMatch(/^localhost:\d+$/)
  await expect.poll(() => view.evaluate('document.querySelector("h1")?.textContent').catch(() => null)).toBe('Your cart')

  const go = async (to: string): Promise<void> => {
    await address.click()
    await address.fill(to)
    await address.press('Enter')
  }
  await go('localhost:49')
  await panel.getByText('Nothing answers at localhost:49').waitFor()
  expect(await address.inputValue()).toBe('localhost:49')
  // The errors are those of this page now.
  await panel.getByRole('button', { name: 'Console: 1 error', exact: true }).waitFor()
  await expect.poll(async () => (await view.place()).visible).toBe(false)
  await page.waitForTimeout(200)
  await t.shot('browser-refused')
  await go('file:///etc/hosts')
  await panel.getByText('This cannot be opened here').waitFor()
}, 60_000)
