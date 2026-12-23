import path from 'node:path'
import { expect, it } from 'vitest'
import { openShop, pageView, shop, shotBoth, start } from './browser_kit'
import { launch, MOD } from './harness'

it('goes with a task into a window of its own and comes back, without loading again', async () => {
  await using t = await launch(shop())
  const { page, app } = t
  const inMain = await openShop(t)
  expect(await inMain.evaluate('window.loads')).toBe(1)

  // The page is a child of the new window, at its place there; the main one has none.
  const palette = page.getByRole('combobox')
  const [window] = await Promise.all([app.waitForEvent('window'), (async () => {
    await page.keyboard.press(`${MOD}+k`)
    await palette.fill('>Open this page in its own')
    await palette.press('Enter')
  })()])
  const inPage = pageView(t, 'page')
  // The window is narrow: there the browser takes the place of the talk, and comes when it is asked for.
  await window.getByTestId('browser-stage').or(window.getByRole('button', { name: 'Browser', exact: true })).first().waitFor()
  if (!(await window.getByTestId('browser-stage').isVisible().catch(() => false))) await window.getByRole('button', { name: 'Browser', exact: true }).click()
  await expect.poll(async () => (await inPage.place().catch(() => null))?.visible, { timeout: 5000 }).toBe(true)
  await expect.poll(async () => {
    const stage = (await window.getByTestId('browser-stage').boundingBox())!
    const { visible, ...place } = await inPage.place()
    return JSON.stringify(place) === JSON.stringify({ x: Math.round(stage.x), y: Math.round(stage.y), width: Math.round(stage.width), height: Math.round(stage.height) }) && visible
  }).toBe(true)
  await expect(inMain.place()).rejects.toThrow('no page')
  expect(await inPage.evaluate('window.loads')).toBe(1)
  await window.waitForTimeout(300)
  await shotBoth(t, 'browser-popped', window)

  // Its keys and the keyboard are those of that window.
  const panel = window.getByRole('region', { name: 'Browser' })
  await inPage.press('input[name=code]')
  await inPage.key('x')
  await expect.poll(() => inPage.evaluate('document.querySelector("input[name=code]").value')).toBe('x')
  await inPage.key('l', [MOD === 'Meta' ? 'meta' : 'control'])
  await expect.poll(() => window.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Address')
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).not.toBe('Address')

  // A menu there lies over a still picture, too.
  await panel.getByRole('button', { name: 'Size and colours' }).click()
  await expect.poll(async () => (await inPage.place()).visible).toBe(false)
  await window.keyboard.press('Escape')
  await expect.poll(async () => (await inPage.place()).visible).toBe(true)

  // The window is closed: the page is in the main one again, as it was.
  await window.close()
  await expect.poll(async () => (await inMain.place().catch(() => null))?.visible, { timeout: 5000 }).toBe(true)
  expect(await inMain.evaluate('[window.loads, document.querySelector("input[name=code]").value]')).toEqual([1, 'x'])
  expect(t.errors).toEqual([])
})

it('shows the browser of one folder in one window at a time', async () => {
  await using t = await launch(shop())
  const { page, app } = t
  const inMain = await openShop(t)
  // Another task of the same folder shows the same browser.
  const id = await start(t, 'Second task', 'Look around')
  await expect.poll(async () => (await inMain.place()).visible).toBe(true)
  const [window] = await Promise.all([app.waitForEvent('window'), page.evaluate(([root, run]) => globalThis.window.cosmo.call('popOuts.open', [root, { place: 'task', run }]), [path.join(t.home, 'shop'), id] as const)])
  const inPage = pageView(t, 'page')
  await window.getByTestId('browser-stage').or(window.getByRole('button', { name: 'Browser', exact: true })).first().waitFor()
  if (!(await window.getByTestId('browser-stage').isVisible().catch(() => false))) await window.getByRole('button', { name: 'Browser', exact: true }).click()
  await window.getByText('This page is on screen in another window').waitFor()
  await window.waitForTimeout(400)
  await shotBoth(t, 'browser-elsewhere', window)
  expect((await inMain.place()).visible).toBe(true)
  await window.getByRole('button', { name: 'Show it here' }).click()
  await expect.poll(async () => (await inPage.place().catch(() => null))?.visible).toBe(true)
  await page.getByText('This page is on screen in another window').waitFor()
  await window.close()
  await expect.poll(async () => (await inMain.place().catch(() => null))?.visible).toBe(true)
  await page.getByText('This page is on screen in another window').waitFor({ state: 'detached' })
  expect(await inMain.evaluate('window.loads')).toBe(1)
  expect(t.errors).toEqual([])
})
