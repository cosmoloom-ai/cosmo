import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { launch, MOD } from './harness'

// On Windows and Linux the system draws the window's buttons into the page, at the upper right. Nothing of Cosmo lies under them (U14).
// On macOS they are elsewhere: there the page is told that it has such a strip, so that this is seen on every system.

const MAC = process.platform === 'darwin'
const PLACES = ['home', 'design', 'code', 'git', 'terminals', 'browser']

const withButtons = (page: Page): Promise<unknown> => page.evaluate((isMac) => {
  if (!isMac) return
  document.documentElement.dataset.platform = 'win32'
  document.documentElement.style.setProperty('--strip', '36px')
}, MAC)

/** What lies where the system has its buttons, and how far down those go. */
const under = (page: Page): Promise<{ found: string[]; height: number }> => page.evaluate((isMac) => {
  const { windowControlsOverlay } = navigator as unknown as { windowControlsOverlay: { visible: boolean; getTitlebarAreaRect(): DOMRect } }
  const free = isMac ? new DOMRect(0, 0, innerWidth - 138, 36) : windowControlsOverlay.getTitlebarAreaRect()
  // The system may have them at the left as well.
  const taken = (box: DOMRect): boolean => box.top < free.bottom - 1 && box.bottom > 0 && (box.right > free.right + 1 || box.left < free.left - 1)
  const found = [...document.querySelectorAll<HTMLElement>('main, button, a, input, h1, h2, dialog[open], [role="menu"], [role="status"], [role="alert"]')].filter((node) => {
    const box = node.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && node.checkVisibility({ visibilityProperty: true }) && taken(box)
  })
  return { found: found.map((node) => `<${node.tagName.toLowerCase()}> ${(node.ariaLabel ?? node.innerText).slice(0, 40)}`), height: free.height }
}, MAC)

it('keeps what the system draws at the top of the window free, on every page, in dialogs and for messages (U14)', async () => {
  await using t = await launch({
    trusted: true, size: [1000, 680], projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } },
    prefs: { notices: { position: 'top-right' } }
  })
  const { page } = t
  await page.getByTestId('new-task').waitFor()
  await withButtons(page)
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
