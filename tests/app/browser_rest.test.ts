import { afterEach, expect, it } from 'vitest'
import { goTo, openShop, pageView, shop } from './browser_kit'
import { launch, type TestApp } from './harness'

afterEach(() => void delete process.env.COSMO_BROWSER_SLEEP_MS)

/** Pages that live now, on screen or not. */
const pages = (t: TestApp): Promise<number> => t.app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((one) => /^http:/.test(one.getURL())).length)

it('goes to sleep when nobody needs it, and wakes where it was', async () => {
  process.env.COSMO_BROWSER_SLEEP_MS = '1200'
  await using t = await launch(shop())
  const { page } = t
  const view = await openShop(t)
  await view.press('nav a:nth-child(2)')
  await expect.poll(() => view.evaluate('document.querySelector("h1").textContent')).toBe('About us')
  // On screen it stays awake.
  await page.waitForTimeout(2500)
  expect(await pages(t)).toBe(1)
  await page.getByRole('button', { name: 'Home' }).first().click()
  await expect.poll(() => pages(t), { timeout: 5000 }).toBe(0)
  await goTo(t, 'Cart page')
  await expect.poll(() => view.evaluate('document.querySelector("h1").textContent').catch(() => null)).toBe('About us')
  await page.getByRole('region', { name: 'Browser' }).getByRole('button', { name: /^Back/ }).click()
  await expect.poll(() => view.evaluate('document.querySelector("h1").textContent')).toBe('Your cart')
  expect(t.errors).toEqual([])
})

it('has its pages again at the next start, but loads none before it is seen', async () => {
  const first = await launch(shop())
  const view = await openShop(first)
  await view.press('nav a:nth-child(3)')
  await expect.poll(() => view.evaluate('document.querySelector("h1").textContent')).toBe('About us')
  await first.quit()
  await using t = await launch({ ...shop(), home: first.home })
  expect(await pages(t)).toBe(0)
  await goTo(t, 'Cart page')
  const panel = t.page.getByRole('region', { name: 'Browser' })
  await expect.poll(() => panel.getByRole('tab').allTextContents()).toEqual(['Your cart', 'About us'])
  await expect.poll(() => panel.getByRole('textbox', { name: 'Address' }).inputValue()).toMatch(/^localhost:\d+\/about$/)
  // Nobody serves it any more, and that is what it says.
  await panel.getByText(/^Nothing answers at localhost:/).first().waitFor()
  expect(await pageView(t).place().then(({ visible }) => visible, () => false)).toBe(false)
})
