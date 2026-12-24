import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { FILES as CODE, prepareShop } from './code_project'
import { GH, hub } from './gh'
import { launch, MOD, type TestApp } from './harness'
import { AGENT, FILES, designed } from './design_project'
import { repository } from './repository'

// What the pointer looks like says what a click does: a hand over what takes one, the text cursor where text is written or selected.

/** What is in view and has the wrong pointer. What takes a click is known by its handler, so nothing has to be listed here. */
const wrong = (page: Page): Promise<string[]> => page.evaluate(() => {
  const found = new Set<string>()
  /** Keeps a click from what lies around it, and does nothing else with it. */
  const onlyStops = (handler: unknown): boolean => /^\(?\w+\)?\s*=>\s*\{?\s*\w+\.stopPropagation\(\);?\s*\}?$/.test(String(handler))
  const takesClick = (node: Element): boolean => {
    // A list that only takes the keyboard when somebody clicks beside its rows.
    if (node.matches('nav[tabindex="-1"]')) return false
    const key = Object.keys(node).find((name) => name.startsWith('__reactProps$'))
    const { onClick } = (key ? (node as unknown as Record<string, { onClick?: unknown }>)[key]! : {})
    return node.matches('button, a[href], summary, select, input:is([type=checkbox], [type=radio], [type=range], [type=color])') || (typeof onClick === 'function' && !onlyStops(onClick))
  }
  const isOff = (node: Element): boolean => node.closest(':disabled, [aria-disabled="true"], [inert]') !== null
  const note = (node: Element, cursor: string, wanted: string): void => {
    const name = (node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 40)
    found.add(`${wanted}, not ${cursor}: <${node.tagName.toLowerCase()} ${node.getAttribute('role') ?? ''} ${String(node.getAttribute('class')).slice(0, 40)}> ${name}`)
  }
  // Where the head moves the window the system keeps the clicks, and no test that sends its own would notice. What comes later in the page counts, and last what lies over it.
  const over = (node: Element): number => Number(node.closest('dialog:modal, :popover-open') !== null)
  const strips = [...document.querySelectorAll('*')].toSorted((a, b) => over(a) - over(b)).flatMap((node) => {
    const mode = getComputedStyle(node).getPropertyValue('-webkit-app-region')
    // A backdrop lies under what it belongs to, over the whole window.
    const behind = over(node) && node.matches(':modal, :popover-open') ? getComputedStyle(node, '::backdrop').getPropertyValue('-webkit-app-region') : 'none'
    return [...(behind === 'none' ? [] : [{ mode: behind, box: new DOMRect(0, 0, innerWidth, innerHeight) }]), ...(mode === 'none' ? [] : [{ mode, box: node.getBoundingClientRect() }])]
  })
  const movesWindow = (x: number, y: number): boolean => strips.findLast(({ box }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom)?.mode === 'drag'
  const isUnderStrip = (node: Element): boolean => {
    const { left, right, top, bottom } = node.getBoundingClientRect()
    return [[(left + right) / 2, (top + bottom) / 2], [left + 3, top + 3], [right - 3, bottom - 3]].some(([x, y]) => node.contains(document.elementFromPoint(x!, y!)) && movesWindow(x!, y!))
  }
  /** Pressed, and let go before anything comes of it. Links in a text, fields and what is drawn have no wave. */
  const stop = (event: Event): void => event.stopPropagation()
  const showsPress = (node: Element): boolean => {
    if (getComputedStyle(node).display === 'inline' || node.matches('input, label, canvas') || node.closest('canvas')) return true
    document.documentElement.addEventListener('pointerdown', stop, true)
    const { left, top, width, height } = node.getBoundingClientRect()
    node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: left + width / 2, clientY: top + height / 2 }))
    document.documentElement.removeEventListener('pointerdown', stop, true)
    const waves = node.getAnimations({ subtree: true }).filter(({ id }) => id === 'wave')
    for (const wave of waves) wave.cancel()
    // It lies under what is in the button: a picture there needs `data-wave`.
    const size = (one: Element): number => one.getBoundingClientRect().width * one.getBoundingClientRect().height
    const hides = (one: Element): boolean => size(one) > size(node) / 2 && (one.matches('img, canvas, iframe') || /^rgb\(/.test(getComputedStyle(one).backgroundColor))
    return waves.length > 0 && (node.matches('[data-wave], :has([data-wave])') || ![...node.querySelectorAll('*')].some(hides))
  }
  const top = [...document.querySelectorAll('dialog:modal')].at(-1)
  for (const node of (top ?? document.body).querySelectorAll('*')) {
    const { width, height } = node.getBoundingClientRect()
    if (!width || !height || !node.checkVisibility({ visibilityProperty: true }) || isOff(node) || node.tagName === 'DIALOG') continue
    const { cursor, userSelect, pointerEvents } = getComputedStyle(node)
    if (pointerEvents === 'none') continue
    if (node.matches('textarea, [contenteditable="true"], input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file])')) {
      if (cursor !== 'text') note(node, cursor, 'text')
      if (isUnderStrip(node)) note(node, 'what moves the window', 'a field')
    } else if (takesClick(node)) {
      if (isUnderStrip(node)) note(node, 'what moves the window', 'a click')
      if (cursor !== 'pointer') note(node, cursor, 'pointer')
      if (!showsPress(node)) note(node, 'nothing', 'a wave when it is pressed')
    } else if (userSelect === 'text' && [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent!.trim()) && !['text', 'pointer'].includes(cursor)) note(node, cursor, 'text')
  }
  return [...found]
})

/** Looks at one page after the other, and says at the end what was wrong on which. */
function walk({ page }: TestApp) {
  const found: string[] = []
  const look = async (name: string): Promise<void> => {
    await page.waitForTimeout(350)
    // Without a project there is only the welcome, on which everything is right.
    expect(await page.getByTestId('new-task').count(), name).toBe(1)
    expect(await page.evaluate(() => document.documentElement.dataset.motion)).toBe('on')
    found.push(...(await wrong(page)).map((what) => `${name}: ${what}`))
  }
  return { found, look }
}
const call = ({ page }: TestApp, name: string, args: unknown[]): Promise<unknown> => page.evaluate(([name, args]) => window.cosmo.call(name, args), [name, args] as const)

it.concurrent('shows on every page and in every dialog what takes a click and where text is', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = []\n' } },
    programs: { gh: GH, claude: claude(`heard(async (text) => { say('All **done**, see [the notes](https://example.com).'); if (text.includes('ask')) await permission('npm test'); await endTurn() })`) },
    prepare: (home) => (repository(path.join(home, 'shop'), 'release'), hub(home))
  })
  const { page } = t
  const { found, look } = walk(t)
  const root = path.join(t.home, 'shop')
  for (const title of ['Empty the cart', 'It will ask']) await call(t, 'sessions.start', [root, { title, prompt: title, placement: 'main' }])
  await page.getByRole('navigation').getByText('Empty the cart').first().click()
  await page.getByRole('log').getByText('All done').waitFor({ timeout: 20_000 })
  await look('task')
  for (const kind of ['launcher', 'palette', 'worktree', 'inbox', 'ports', 'resources', 'quickOpen', 'keymap', 'recipes']) {
    await call(t, 'popOuts.openInMain', [{ kind, options: kind === 'worktree' ? { create: {} } : {} }])
    await page.locator('dialog:modal').waitFor()
    await look(`over ${kind}`)
    for (let n = 0; n < 3 && (await page.locator('dialog:modal').count()) > 0; n++) {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(150)
    }
  }
  const pages = [
    ...['now', 'board', 'activity', 'history', 'automations'].map((view) => ({ place: 'home', view })),
    ...['changes', 'history', 'pulls', 'issues', 'ci'].map((view) => ({ place: 'git', view })), { place: 'terminals', shell: null }
  ]
  for (const shown of pages) {
    await call(t, 'popOuts.showInMain', [root, shown])
    await look(Object.values(shown).filter(Boolean).join(' '))
  }
  await page.keyboard.press(`${MOD}+Comma`)
  const sections = page.locator('[data-testid^="settings-"][aria-current], nav [data-testid^="settings-"]')
  await sections.first().waitFor()
  const names = await sections.evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.testid!))
  expect(names).toEqual(expect.arrayContaining(['settings-general', 'settings-agents', 'settings-shortcuts', 'settings-about']))
  for (const section of names) {
    await page.getByTestId(section).click()
    await look(section)
  }
  expect(found).toEqual([])
  expect(t.errors).toEqual([])
}, 90_000)

it.concurrent('shows it in the files, the editor, the search and the plan', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: CODE, klinik: FILES }, programs: { claude: AGENT }, prepare: (home) => {
      prepareShop(home)
      designed(path.join(home, 'klinik'))
    }
  })
  const { page } = t
  const { found, look } = walk(t)
  await call(t, 'popOuts.showInMain', [path.join(t.home, 'shop'), { place: 'code' }])
  const folder = page.getByRole('treeitem', { name: /^src/ }).first()
  await folder.click()
  await look('files')
  await page.getByRole('treeitem', { name: /cart\.ts/ }).first().click()
  await page.locator('.cm-content').first().waitFor()
  await look('editor')
  await page.keyboard.press(`${MOD}+Shift+f`)
  await page.keyboard.type('listPrice')
  await look('search')
  await call(t, 'popOuts.showInMain', [path.join(t.home, 'shop'), { place: 'design', view: 'diagrams' }])
  await page.getByTestId('diagram-new').click()
  await look('new diagram')
  await page.keyboard.press('Escape')
  await call(t, 'popOuts.showInMain', [path.join(t.home, 'shop'), { place: 'git', view: 'changes' }])
  await page.getByRole('option', { name: /cart\.ts/ }).first().click()
  await look('changes')
  await call(t, 'workspaces.open', [path.join(t.home, 'klinik')])
  for (const view of ['diagrams', 'diagrams/.cosmo/diagrams/klinik.json', 'contracts', 'screens', 'screens/free-times']) {
    const [, name, item] = /^(\w+)\/?(.*)$/.exec(view)!
    await call(t, 'popOuts.showInMain', [path.join(t.home, 'klinik'), { place: 'design', view: name, item: item || undefined }])
    await look(`design ${view}`)
  }
  expect(found).toEqual([])
  expect(t.errors).toEqual([])
}, 60_000)
