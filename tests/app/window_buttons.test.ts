import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { launch, MOD } from './harness'

// On Windows and Linux the system draws the window's buttons into the page, at the upper right. Nothing of Cosmo lies under them (U14).
// On macOS they are elsewhere: there the page is told that it has such a strip, so that this is seen on every system.

const MAC = process.platform === 'darwin'
const PLACES = ['home', 'design', 'code', 'git', 'terminals', 'browser']

const withButtons = (page: Page, height: number): Promise<unknown> => page.evaluate(([isMac, height]) => {
  if (!isMac) return
  document.documentElement.dataset.platform = 'win32'
  document.documentElement.style.setProperty('--strip', `${height}px`)
  document.documentElement.style.setProperty('--strip-end', '138px')
}, [MAC, height] as const)

/** What lies where the system has its buttons, and how far down those go. */
const under = (page: Page, height = 36): Promise<{ found: string[]; height: number }> => page.evaluate(([isMac, height]) => {
  const { windowControlsOverlay } = navigator as unknown as { windowControlsOverlay: { visible: boolean; getTitlebarAreaRect(): DOMRect } }
  const free = isMac ? new DOMRect(0, 0, innerWidth - 138, height) : windowControlsOverlay.getTitlebarAreaRect()
  // The system may have them at the left as well.
  const taken = (box: DOMRect): boolean => box.top < free.bottom - 1 && box.bottom > 0 && (box.right > free.right + 1 || box.left < free.left - 1)
  const found = [...document.querySelectorAll<HTMLElement>('main, button, a, input, h1, h2, dialog[open], [role="menu"], [role="status"], [role="alert"]')].filter((node) => {
    const box = node.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && node.checkVisibility({ visibilityProperty: true }) && taken(box)
  })
  return { found: found.map((node) => `<${node.tagName.toLowerCase()}> ${(node.ariaLabel ?? node.innerText).slice(0, 40)}`), height: free.height }
}, [MAC, height] as const)

it('keeps what the system draws at the top of the window free, on every page, in dialogs and for messages (U14)', async () => {
  await using t = await launch({
    trusted: true, size: [1000, 680], projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } },
    prefs: { notices: { position: 'top-right' } }
  })
  const { page } = t
  await page.getByTestId('new-task').waitFor()
  await withButtons(page, 36)
  const free = async (name: string): Promise<void> => {
    await page.waitForTimeout(350)
    await t.shot(`buttons-${name}`)
    const { found, height } = await under(page)
    expect.soft([name, found]).toEqual([name, []])
    expect(height).toBeGreaterThan(20)
  }
  for (const place of PLACES) {
    await page.getByTestId(`place-${place}`).click()
    await free(place)
  }
  await page.keyboard.press(`${MOD}+k`)
  await page.getByRole('combobox').fill('>Reload settings')
  await page.keyboard.press('Enter')
  await page.getByText('Settings reloaded').waitFor()
  await free('a message')
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByRole('dialog').waitFor()
  await free('settings')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await free('without the sidebar')
  // The sheet begins just below them.
  const sheet = (await page.getByRole('main').boundingBox())!
  expect(Math.abs(sheet.y - (await under(page)).height)).toBeLessThanOrEqual(1)
  expect(t.errors).toEqual([])
})

it('keeps them free in a window with one page alone, whose head is the title bar (U14)', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } } })
  const root = path.join(t.home, 'shop')
  for (const shown of [{ place: 'home', view: 'board' }, { place: 'code', file: 'src/cart.ts' }]) {
    const [alone] = await Promise.all([t.app.waitForEvent('window'), t.page.evaluate(([root, shown]) => window.cosmo.call('popOuts.open', [root, shown]), [root, shown] as const)])
    await alone.locator('header').first().waitFor()
    await withButtons(alone, 52)
    await alone.waitForTimeout(350)
    if (process.env.COSMO_SHOTS) await alone.screenshot({ path: path.join(process.env.COSMO_SHOTS, `buttons-alone-${shown.place}.png`) })
    const { found, height } = await under(alone, 52)
    // The sheet itself is behind them there, with nothing on it.
    expect([shown.place, found.filter((what) => !what.startsWith('<main>'))]).toEqual([shown.place, []])
    const head = (await alone.locator('header').first().boundingBox())!
    expect(Math.abs(head.height - height), 'the buttons are as high as the head').toBeLessThanOrEqual(1)
  }
  expect(t.errors).toEqual([])
})
