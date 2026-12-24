import { expect, it } from 'vitest'
import { pageView, shop, shotBoth } from './browser_kit'
import { launch, MOD } from './harness'

const PAGE = '<!doctype html><title>Our shop</title><link rel="icon" href="data:image/gif;base64,R0lGODlhAQABAIAAAP8AAAAAACwAAAAAAQABAAACAkQBADs="><style>body { font: 16px system-ui; margin: 40px }</style><h1>Our shop</h1><button id="buy">Buy now</button>'

it('is there for a project without a task, and what is noted on its page begins one', async () => {
  await using t = await launch({ ...shop(), projects: { shop: { 'index.html': PAGE } } })
  const { page } = t
  await page.getByTestId('place-browser').click()
  const panel = page.getByRole('region', { name: 'Browser' })
  await panel.getByRole('button', { name: 'Open index.html' }).click()
  const view = pageView(t)
  await expect.poll(() => view.evaluate('document.querySelector("h1")?.textContent').catch(() => null), { timeout: 10_000 }).toBe('Our shop')
  await shotBoth(t, 'browser-place')

  // It stays as it was while something else is on screen, and the key leads back to it.
  await page.getByTestId('place-code').click()
  await expect.poll(async () => (await view.place()).visible).toBe(false)
  await page.keyboard.press(`${MOD}+Shift+b`)
  await expect.poll(async () => (await view.place()).visible).toBe(true)

  // Here there is nothing else to search, wherever the keyboard is.
  await page.getByTestId('place-browser').focus()
  await page.keyboard.press(`${MOD}+f`)
  await page.getByRole('textbox', { name: 'Find in the page' }).fill('shop')
  await panel.getByText('1 of 1').waitFor()
  await page.keyboard.press('Escape')

  // A site that cannot be reached does not wear the sign of the last one.
  const address = panel.getByRole('textbox', { name: 'Address' })
  const sign = panel.locator('img[src^="data:image/gif"]')
  await expect.poll(() => sign.count()).toBe(2) // In its tab and at the address.
  await address.fill('http://127.0.0.1:59321/')
  await address.press('Enter')
  await panel.getByRole('button', { name: 'Try again' }).waitFor()
  expect(await sign.count()).toBe(0)
  await panel.getByRole('button', { name: /^Back/ }).click()
  await expect.poll(() => view.evaluate('document.querySelector("h1")?.textContent').catch(() => null), { timeout: 10_000 }).toBe('Our shop')

  await panel.getByRole('button', { name: 'Point at something' }).click()
  await panel.getByText('Click what should change').waitFor()
  await view.press('#buy')
  const note = page.getByRole('textbox', { name: 'What should change here?' })
  await note.fill('Make it green')
  await note.press('Enter')
  const launcher = page.getByTestId('launcher')
  await launcher.getByText('Make it green').waitFor()
  await launcher.getByTestId('brief').fill('Mind the contrast.')
  await t.shot('browser-place-task')
  await page.getByTestId('start').click()
  await page.getByRole('log').getByText(/Heard: .*Mind the contrast/s).waitFor({ timeout: 20_000 })
  expect(t.errors).toEqual([])
}, 60_000)
