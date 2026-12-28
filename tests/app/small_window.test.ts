import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { hub, GH } from './gh'
import { launch } from './harness'
import { repository } from './repository'

// L1: every page at 1000 × 680 with the sidebar open, in Turkish. The pages of Code, Plan and the settings have tests of their own.

const PAGES = [
  ...['now', 'board', 'activity', 'history', 'automations', 'usage', 'database'].map((view) => ({ place: 'home', view })),
  ...['changes', 'history', 'pulls', 'issues', 'ci'].map((view) => ({ place: 'git', view })),
  { place: 'terminals', shell: null }
]
const OVERLAYS = ['launcher', 'palette', 'worktree', 'inbox', 'ports', 'resources', 'quickOpen', 'keymap', 'recipes', 'emulator']

/** What runs over an edge, buttons that are cut, things of a head that lie over each other, and keys in place of their texts. */
const wrong = (page: Page): Promise<string[]> => page.evaluate(() => {
  const found: string[] = []
  const nameOf = (node: HTMLElement): string => node.innerText || node.ariaLabel || node.tagName
  const scrolls = (node: HTMLElement | null): boolean => node !== null && ((node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible') || scrolls(node.parentElement))
  const top = [...document.querySelectorAll<HTMLElement>('dialog:modal')].at(-1)
  if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) found.push('the window scrolls')
  // Where the app's messages come up: whole in the window, over every page and in every dialog.
  const messages = document.querySelector('[popover][data-at]')!.getBoundingClientRect()
  if (messages.top < 0 || messages.bottom > innerHeight) found.push('messages would lie outside of the window')
  if (top) {
    const { left, right, top: from, bottom } = top.getBoundingClientRect()
    if (left < 0 || from < 0 || right > innerWidth || bottom > innerHeight) found.push('the dialog is larger than the window')
  }
  for (const node of (top ?? document).querySelectorAll<HTMLElement>('button, h1, h2, p, input, [role="status"]')) {
    const { left, right, width } = node.getBoundingClientRect()
    if (!width || !node.checkVisibility()) continue
    if ((right > innerWidth + 1 || left < -1) && !scrolls(node.parentElement)) found.push(`outside: ${nameOf(node)}`)
    if (node.tagName === 'BUTTON' && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX === 'hidden' && !node.querySelector('.cut')) found.push(`cut: ${nameOf(node)}`)
    if (/^[a-z_]+(\.[a-z_]+)+$/.test(node.innerText?.trim() ?? '')) found.push(`no text: ${node.innerText}`)
  }
  // A title stands once on a page (L9).
  const titles = [...(top ?? document).querySelectorAll<HTMLElement>('h1, h2, h3')].filter((title) => title.checkVisibility()).map((title) => title.innerText.trim())
  found.push(...titles.filter((title, i) => title && titles.indexOf(title) !== i).map((title) => `twice: ${title}`))
  for (const head of (top ?? document).querySelectorAll('header')) {
    const parts = [...head.querySelectorAll<HTMLElement>('button, h1, h2, input')].filter((part) => part.checkVisibility() && part.getBoundingClientRect().width)
    for (const [i, one] of parts.entries()) {
      for (const other of parts.slice(i + 1)) {
        if (one.contains(other) || other.contains(one) || scrolls(one.parentElement)) continue
        const [a, b] = [one.getBoundingClientRect(), other.getBoundingClientRect()]
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) found.push(`over each other: ${nameOf(one)} / ${nameOf(other)}`)
      }
    }
  }
  return found
})

it('shows every page and every dialog whole in the smallest window, in Turkish and in the light (L1, L5, L9)', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = []\n' } }, size: [1000, 680], config: { locale: 'tr', theme: 'light' },
    programs: { gh: GH, claude: claude(`heard(async (text) => { say('Hepsi tamam.'); if (text.includes('izin')) await permission('npm test -- a/very/long/path/of/a/test/that/goes/on.test.ts'); await endTurn() })`) },
    prepare: (home) => (repository(path.join(home, 'shop'), 'a-branch-with-a-name-that-is-much-longer-than-any-list-has-room-for'), hub(home))
  })
  const { page, home } = t
  const root = path.join(home, 'shop')
  const call = (name: string, args: unknown[]): Promise<unknown> => page.evaluate(([name, args]) => window.cosmo.call(name, args), [name, args] as const)
  const looks = async (name: string): Promise<void> => {
    await page.waitForTimeout(500)
    await t.shot(`smallest-${name}`)
    expect.soft([name, await wrong(page)]).toEqual([name, []])
  }
  const begin = (title: string): Promise<unknown> => call('sessions.start', [root, { title, prompt: title, placement: 'main' }])
  await begin('Sepeti boşaltan düğmeyi her sayfada aynı yere koy')
  await page.getByRole('navigation').getByText(/Sepeti boşaltan/).first().click()
  await page.getByRole('log').getByText('Hepsi tamam.').waitFor()
  // On Home a question is on the page itself, and no card comes: so it is asked while the user is here.
  await begin('Uzun adlı bir görev: izin ister ve bekler')
  // What an agent asks stands above the message box, not on it (L5).
  const card = page.getByRole('status').filter({ has: page.getByRole('button', { name: /İzin ver/ }) })
  await card.waitFor({ timeout: 20_000 })
  await looks('task')
  const [asks, box] = [(await card.boundingBox())!, (await page.locator('[data-message-box]').boundingBox())!]
  expect(asks.y + asks.height).toBeLessThanOrEqual(box.y)
  // Nothing opens over an open dialog: each is closed before the next one.
  const dialog = page.locator('dialog:modal')
  const seen = new Set<string>()
  for (const kind of OVERLAYS) {
    await call('popOuts.openInMain', [{ kind, options: kind === 'worktree' ? { create: {} } : {} }])
    await dialog.waitFor()
    await looks(`over-${kind}`)
    // Over a dialog the box behind it does not count: the card goes down into the corner. The Inbox has the question itself, and then the card is gone.
    if (!seen.size) await expect.poll(() => card.boundingBox().then((at) => [kind, Math.round(at!.y + at!.height)])).toEqual([kind, (await page.evaluate(() => innerHeight)) - 16])
    seen.add(await dialog.evaluate((element: HTMLElement) => element.innerHTML.replaceAll(/<svg.*?<\/svg>/g, '').slice(0, 2000)))
    for (let n = 0; n < 3 && (await dialog.count()) > 0; n++) {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(250)
    }
    expect([kind, await dialog.count()]).toEqual([kind, 0])
  }
  expect(seen.size).toBe(OVERLAYS.length)
  for (const shown of PAGES) {
    await call('popOuts.showInMain', [root, shown])
    await looks(Object.values(shown).filter(Boolean).join('-'))
  }
  expect(t.errors).toEqual([])
}, 120_000)
