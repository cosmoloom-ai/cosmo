import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { FILES as CODE, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'
import { FILES, planned } from './plan_project'

// Everything that opens and closes does it with an animation, and nothing at all moves once the user has turned them off.

const soon = <T>(ask: () => T | Promise<T>) => expect.poll(ask, { timeout: 8000 })
interface Seen { came: string[]; went: string[] }

/** Notes from now on what comes in with an animation and what goes with one; each call gives what is new since the last. */
async function watch({ page }: TestApp): Promise<() => Promise<Seen>> {
  await page.evaluate(() => {
    const seen: Seen = { came: [], went: [] }
    const nameOf = (node: Element): string => String(node.getAttribute('class')).split(' ')[0]!.replace(/^_|_\w+_\d+$/g, '')
    const note = (animation: Animation, way: 'came' | 'went'): void => {
      const { target } = animation.effect as KeyframeEffect
      seen[way].push(`${nameOf(target!)}: ${(animation as CSSAnimation).animationName ?? 'glides'}`)
    }
    new MutationObserver((changes) => {
      for (const node of changes.flatMap(({ addedNodes }) => [...addedNodes])) {
        if (!(node instanceof HTMLElement) || !node.isConnected) continue
        // A menu shows its look with the next picture.
        if ('leaving' in node.dataset) requestAnimationFrame(() => { for (const one of node.getAnimations({ subtree: true })) if ((one.effect as KeyframeEffect).target === node) note(one, 'went') })
        else for (const one of node.getAnimations({ subtree: true })) if (!(one.effect as KeyframeEffect).target!.closest('[data-leaving]')) note(one, 'came')
      }
    }).observe(document.body, { subtree: true, childList: true })
    Object.assign(window, { seen: () => ({ came: seen.came.splice(0), went: seen.went.splice(0) }) })
  })
  return () => page.evaluate(() => (window as unknown as { seen: () => Seen }).seen())
}
async function start(): Promise<TestApp> {
  const t = await launch({
    trusted: true, projects: { shop: CODE, klinik: FILES }, programs: { claude: claude('') }, prepare: (home) => {
      prepareShop(home)
      planned(path.join(home, 'klinik'))
    }
  })
  await t.page.getByTestId('new-task').waitFor()
  await t.page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(t.home, 'klinik'))
  return t
}
const show = ({ page, home }: TestApp, project: string, to: object): Promise<unknown> => page.evaluate((args) => window.cosmo.call('popOuts.showInMain', args), [path.join(home, project), to])
/** What still goes on its way out. */
const leaving = ({ page }: TestApp): Promise<number> => page.locator('[data-leaving]').count()

it('dialogs, menus, panels, tabs and messages go the way they came', async () => {
  await using t = await start()
  const { page } = t
  const seen = await watch(t)
  const went: string[] = []
  const gone = (...what: string[]) => soon(async () => (went.push(...(await seen()).went), what.filter((one) => !went.includes(one)))).toEqual([])

  // A dialog: closed at once, for whoever uses it; what is left is for the eye only.
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByRole('dialog').waitFor()
  expect((await seen()).came).toContain('dialog: rise')
  const closed = await page.evaluate(() => {
    const dialog = document.querySelector<HTMLDialogElement>('dialog:modal')!
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    return new Promise<object>((done) => queueMicrotask(() => {
      const look = document.querySelector<HTMLElement>('[data-leaving]')!
      done({ open: document.querySelectorAll('dialog:modal').length, isDead: look.inert && look.ariaHidden === 'true', tests: look.querySelectorAll('[data-testid], [data-context], [data-setting]').length, place: [dialog.isConnected, look.style.position] })
    }))
  })
  expect(closed).toEqual({ open: 0, isDead: true, tests: 0, place: [false, 'fixed'] })
  await gone('dialog: rise', 'dialog: appear')
  await soon(() => leaving(t)).toBe(0)

  // A menu, and what is picked in it is there while the menu still fades.
  await show(t, 'klinik', { place: 'plan', view: 'tasks' })
  const card = page.locator('[data-task]').first()
  await card.click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Escape')
  await gone('menu: drop')

  // The panel of a task.
  await card.click()
  await page.getByTestId('task-panel').waitFor()
  expect((await seen()).came).toContain('panel: slide')
  await soon(() => page.getByTestId('task-panel').evaluate((panel) => panel.getAnimations().length)).toBe(0)
  // Nothing of it changes on its way out: the browser would give what lies over the window a border and a background.
  const looks = await page.getByTestId('task-panel').evaluate((panel) => {
    const lookOf = (node: Element): string[] => {
      const { padding, borderWidth, backgroundColor, color, display, boxShadow } = getComputedStyle(node)
      const { width, height, left, top } = node.getBoundingClientRect()
      return [padding, borderWidth, backgroundColor, color, display, boxShadow, ...[width, height, left, top].map((n) => n.toFixed(1))]
    }
    const before = [panel, ...panel.querySelectorAll('h2, h3, button, svg')].map(lookOf)
    panel.querySelector<HTMLElement>('button[aria-label="Close"]')!.click()
    return new Promise<unknown[]>((done) => queueMicrotask(() => {
      const look = document.querySelector('[data-leaving]')!
      done([before, [look, ...look.querySelectorAll('h2, h3, button, svg')].map(lookOf)])
    }))
  })
  expect(looks[1]).toEqual(looks[0])
  expect(await page.getByTestId('task-panel').count()).toBe(0)
  await gone('panel: slide')

  // A tab, a folder and the explorer.
  await show(t, 'shop', { place: 'code' })
  const file = (name: string) => page.getByRole('treeitem', { name })
  await file('src').first().click()
  await file('price.ts').click({ button: 'middle' })
  await file('cart.ts').first().click({ button: 'middle' })
  await soon(() => page.getByTestId('code-tab').count()).toBe(2)
  await seen()
  await page.getByTestId('code-tab').first().click({ button: 'middle' })
  expect(await page.getByTestId('code-tab').count()).toBe(1)
  await gone('tab: glides')
  await page.getByTestId('explorer-toggle').click()
  await gone('explorer: appear')
  await soon(() => leaving(t)).toBe(0)
  expect(t.errors).toEqual([])
}, 60_000)

it('what folds grows and shrinks, and turns round on its way', async () => {
  await using t = await start()
  const { page } = t
  await show(t, 'klinik', { place: 'plan', view: 'manifest' })
  const rule = page.locator('[data-rule]').first()
  const line = rule.locator('button[aria-expanded]').first()
  await line.waitFor()
  /** The heights of the rule from the click on, drawn picture by drawn picture. */
  const heights = (): Promise<number[]> => rule.evaluate(async (node) => {
    const all = [node.clientHeight]
    node.querySelector<HTMLElement>('button[aria-expanded]')!.click()
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame)
      all.push(node.clientHeight)
      if (i > 3 && !node.getAnimations({ subtree: true }).length) break
    }
    return all
  })
  const opened = await heights()
  const [low, high] = [opened[0]!, opened.at(-1)!]
  expect(high).toBeGreaterThan(low + 60)
  expect(opened.filter((height) => height > low + 8 && height < high - 8).length).toBeGreaterThan(1)
  const shut = await heights()
  expect(shut.at(-1)).toBeLessThan(low + 12)
  expect(shut.filter((height) => height > low + 8 && height < high - 8).length).toBeGreaterThan(1)
  await soon(() => rule.locator('textarea').count()).toBe(0)
  // Opened, closed and opened again faster than it moves: open it is.
  for (let i = 0; i < 3; i++) await line.dispatchEvent('click')
  await soon(() => rule.locator('textarea').count()).toBe(1)
  await page.waitForTimeout(400)
  expect(await rule.locator('textarea').isVisible()).toBe(true)
  expect(await rule.evaluate((node) => node.clientHeight)).toBe(high)
  expect(t.errors).toEqual([])
}, 60_000)

/** Chooses a tab in the head of the page, and says what moves with the next picture: the mark of the tabs, and the page from its side. */
const choose = ({ page }: TestApp, name: string) => page.evaluate(async (name) => {
  const tab = [...document.querySelectorAll<HTMLElement>('main > header [role=radio]')].find((one) => one.firstChild!.textContent === name)!
  tab.focus()
  tab.click()
  await new Promise(requestAnimationFrame)
  const main = document.querySelector('main')!
  const on = main.querySelector<HTMLElement>(':scope > header [role=radio][aria-checked=true]')!
  const moving = document.getAnimations().map(({ effect }) => effect as KeyframeEffect)
  return {
    name: on.firstChild!.textContent, mark: moving.some(({ target, pseudoElement }) => target === on && pseudoElement === '::before'), way: Number(main.style.getPropertyValue('--from-x')),
    // Who goes through the tabs by keyboard stays on them, except where the page has a search of its own.
    keeps: main.contains(document.activeElement)
  }
}, name)

it('the tabs of a page slide to the one chosen, and what it shows comes from there', async () => {
  await using t = await start()
  const { page } = t
  const pages = { Home: ['Now', 'Board', 'Activity', 'History', 'Automations'], Plan: ['Overview', 'Tasks', 'Diagrams', 'Contracts', 'Screens', 'Manifest', 'Memory', 'Notes'], Git: ['Changes', 'History', 'Pull requests', 'Issues'] }
  for (const [place, names] of Object.entries(pages)) {
    await page.getByRole('navigation', { name: 'Pages' }).getByRole('button', { name: place, exact: true }).click()
    await page.locator('main > header [role=radio][aria-checked=true]').filter({ hasText: names[0] }).waitFor()
    // There at once, also while the code of a view is still on its way, and slowly back.
    for (const name of names.slice(1)) expect(await choose(t, name), `${place}: ${name}`).toEqual({ name, mark: true, way: 1, keeps: true })
    for (const name of names.slice(0, -1).toReversed()) {
      await page.waitForTimeout(250)
      expect(await choose(t, name), `${place}: back to ${name}`).toEqual({ name, mark: true, way: -1, keeps: true })
    }
    await soon(() => page.locator('main > :not(header)').first().evaluate((shown) => getComputedStyle(shown).animationName)).toBe('arrive')
  }
  expect(t.errors).toEqual([])
}, 60_000)

/** Chooses a page in a list at the left, and says what moves with the next picture: the mark of the list, and from where the page comes. */
const turnTo = ({ page }: TestApp, id: string) => page.evaluate(async (id) => {
  const item = document.querySelector<HTMLElement>(`[data-testid=${id}]`)!
  item.click()
  await new Promise(requestAnimationFrame)
  const shown = (item.closest('dialog') ?? document).querySelector('main')!
  return {
    mark: document.getAnimations().some(({ effect }) => (effect as KeyframeEffect).target === item && (effect as KeyframeEffect).pseudoElement === '::before'),
    way: Number(shown.style.getPropertyValue('--from-y'))
  }
}, id)

it('the lists of pages slide to the one chosen, and it comes from there', async () => {
  await using t = await start()
  const { page } = t
  const lists = { place: ['home', 'plan', 'code', 'git', 'terminals'], settings: ['general', 'appearance', 'agents', 'terminal', 'about'] }
  for (const [list, names] of Object.entries(lists)) {
    if (list === 'settings') await page.keyboard.press(`${MOD}+Comma`)
    await page.getByTestId(`${list}-${names[0]}`).click()
    await page.waitForTimeout(400)
    for (const name of names.slice(1)) expect(await turnTo(t, `${list}-${name}`), `${list}: ${name}`).toEqual({ mark: true, way: 1 })
    for (const name of names.slice(0, -1).toReversed()) {
      await page.waitForTimeout(350)
      expect(await turnTo(t, `${list}-${name}`), `${list}: back to ${name}`).toEqual({ mark: true, way: -1 })
    }
    // What opens in the page after that comes from nowhere.
    await soon(() => page.evaluate(() => [...document.querySelectorAll('main')].map((main) => main.style.cssText + String(main.hasAttribute('data-new'))).join())).toMatch(/^false(,false)?$/)
  }
  expect(t.errors).toEqual([])
}, 60_000)

it('nothing moves once the user has turned animations off, from the moment they do', async () => {
  await using t = await start()
  const { page } = t
  const seen = await watch(t)
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-appearance').click()
  await page.getByRole('switch', { name: 'Animations' }).click()
  await soon(() => page.evaluate(() => document.documentElement.dataset.motion)).toBe('off')
  await t.shot('motion-off')
  await soon(() => leaving(t)).toBe(0)
  await seen()

  await page.keyboard.press('Escape')
  await show(t, 'klinik', { place: 'plan', view: 'tasks' })
  expect(await choose(t, 'Diagrams')).toMatchObject({ name: 'Diagrams', mark: false })
  expect(await choose(t, 'Tasks')).toMatchObject({ name: 'Tasks', mark: false })
  expect(await turnTo(t, 'place-git')).toMatchObject({ mark: false })
  await show(t, 'klinik', { place: 'plan', view: 'tasks' })
  const card = page.locator('[data-task]').first()
  await card.click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Escape')
  await card.click()
  await page.getByTestId('task-panel').getByRole('button', { name: 'Close' }).click()
  await show(t, 'klinik', { place: 'plan', view: 'manifest' })
  const line = page.locator('[data-rule] button[aria-expanded]').first()
  await line.click()
  await page.locator('[data-rule] textarea').first().waitFor()
  await line.click()
  expect(await page.locator('[data-rule] textarea').count()).toBe(0)
  const { came, went } = await seen()
  expect(went).toEqual([])
  // With a duration of nothing they are over before anything is drawn.
  expect(await page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
  expect(came.filter((one) => one.endsWith('glides'))).toEqual([])
  expect(t.errors).toEqual([])
}, 60_000)
