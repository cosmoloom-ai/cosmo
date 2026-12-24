import path from 'node:path'
import type { Locator } from 'playwright'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { FILES as CODE, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'
import { designed, FILES } from './design_project'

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
      designed(path.join(home, 'klinik'))
    }
  })
  await t.page.getByTestId('new-task').waitFor()
  await t.page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(t.home, 'klinik'))
  return t
}
const show = ({ page, home }: TestApp, project: string, to: object): Promise<unknown> => page.evaluate((args) => window.cosmo.call('popOuts.showInMain', args), [path.join(home, project), to])
/** Opens a diagram and selects a box of it, whose fields then show beside it. */
async function inspect(t: TestApp): Promise<void> {
  await show(t, 'klinik', { place: 'design', view: 'diagrams', item: '.cosmo/diagrams/klinik.json' })
  await soon(() => t.page.getByTestId('diagram-canvas').getAttribute('data-view')).toBeTruthy()
  // The keys walk from box to box once one is selected.
  await t.page.getByTestId('diagram-canvas').focus()
  await t.page.keyboard.press(`${MOD}+a`)
  await t.page.keyboard.press('Tab')
  await t.page.getByTestId('diagram-more-fields').waitFor()
}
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
  await show(t, 'klinik', { place: 'design', view: 'diagrams' })
  const card = page.getByTestId('diagram-card').first()
  await card.click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Escape')
  await gone('menu: drop')

  // The panel beside a screen.
  await show(t, 'klinik', { place: 'design', view: 'screens', item: 'free-times' })
  const panel = page.getByRole('complementary', { name: 'Notes and details' })
  await page.getByRole('button', { name: 'Notes and details' }).click()
  await panel.waitFor()
  expect((await seen()).came).toContain('details: slide')
  await soon(() => panel.evaluate((node) => node.getAnimations().length)).toBe(0)
  // Nothing of it changes on its way out: the browser would give what lies over the window a border and a background.
  const looks = await panel.evaluate((panel) => {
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
  expect(await panel.count()).toBe(0)
  await gone('details: slide')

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
  const panel = page.getByTestId('diagram-inspector')
  await inspect(t)
  const line = page.getByTestId('diagram-more-fields')
  /** How high what is folded is from the click on, drawn picture by drawn picture. */
  const heights = (): Promise<number[]> => panel.evaluate(async (node) => {
    const height = (): number => node.querySelector('[data-fold]')?.getBoundingClientRect().height ?? 0
    const all = [height()]
    node.querySelector<HTMLElement>('[data-testid="diagram-more-fields"]')!.click()
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame)
      all.push(height())
      if (i > 3 && !node.getAnimations({ subtree: true }).length) break
    }
    return all
  })
  const inside = panel.locator('[data-fold] input, [data-fold] textarea, [data-fold] button')
  const opened = await heights()
  const high = opened.at(-1)!
  expect(opened[0]).toBe(0)
  expect(high).toBeGreaterThan(60)
  expect(opened.filter((height) => height > 8 && height < high - 8).length).toBeGreaterThan(1)
  const shut = await heights()
  expect(shut.at(-1)).toBeLessThan(12)
  expect(shut.filter((height) => height > 8 && height < high - 8).length).toBeGreaterThan(1)
  await soon(() => inside.count()).toBe(0)
  // Opened, closed and opened again faster than it moves: open it is.
  for (let i = 0; i < 3; i++) await line.dispatchEvent('click')
  await soon(() => inside.count()).toBeGreaterThan(0)
  await page.waitForTimeout(400)
  expect(await panel.locator('[data-fold]').evaluate((node) => node.getBoundingClientRect().height)).toBe(high)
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
  const pages = { Home: ['Now', 'Board', 'Activity', 'History', 'Automations'], 'Diagrams & Screens': ['Diagrams', 'Screens', 'Contracts'], Git: ['Changes', 'History', 'Pull requests', 'Issues'] }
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

/** Chooses a page in a list at the left, and says what moves from then on until it is long there. */
const turnTo = ({ page }: TestApp, id: string) => page.evaluate(async (id) => {
  const moved = new Set<string>()
  document.querySelector<HTMLElement>(`[data-testid=${id}]`)!.click()
  for (const start = performance.now(); performance.now() - start < 800;) {
    await new Promise(requestAnimationFrame)
    for (const one of document.getAnimations()) {
      const { target, pseudoElement } = one.effect as KeyframeEffect
      // What goes on by itself (the pet, a session at work) is no answer to the click.
      if (one.playState === 'running' && one.effect!.getComputedTiming().iterations === 1 && !target!.closest('[data-testid=pet]')) moved.add(`${target!.outerHTML.slice(0, 90)} ${pseudoElement ?? ''} ${(one as CSSAnimation).animationName ?? (one as CSSTransition).transitionProperty ?? ''}`)
    }
  }
  return [...moved]
}, id)

it('a page chosen in a list at the left is there at once: neither the list nor the page moves', async () => {
  await using t = await start()
  const { page } = t
  const lists = { place: ['home', 'design', 'code', 'git', 'terminals', 'browser', 'home'], settings: ['appearance', 'agents', 'terminal', 'about', 'general'] }
  for (const [list, names] of Object.entries(lists)) {
    if (list === 'settings') await page.keyboard.press(`${MOD}+Comma`)
    await page.getByTestId(`${list}-${names[0]}`).waitFor()
    await page.waitForTimeout(700)
    for (const name of names) expect(await turnTo(t, `${list}-${name}`), `${list}: ${name}`).toEqual([])
  }
  // What is opened in the page after that comes as ever.
  expect(await page.locator('[data-still]').count()).toBe(0)
  expect(t.errors).toEqual([])
}, 60_000)

/** Who shows a wave at the moment, and how far it has come and how strong it is. */
const waves = ({ page }: TestApp) => page.evaluate(() => [...new Set(document.getAnimations().filter(({ id }) => id === 'wave').map(({ effect }) => (effect as KeyframeEffect).target as HTMLElement))].map((button) => {
  const over = button.getAnimations({ subtree: true }).map(({ id, effect }) => id === 'wave' && (effect as KeyframeEffect).pseudoElement).find(Boolean)
  const style = getComputedStyle(button, over || undefined)
  const [, x, y] = /circle at ([\d.]+)px ([\d.]+)px/.exec(style.backgroundImage) ?? []
  return { name: button.dataset.testid ?? button.ariaLabel ?? button.innerText.trim(), x: Math.round(Number(x)), y: Math.round(Number(y)), reach: parseFloat(style.getPropertyValue('--wave-reach')), ink: Number(style.getPropertyValue('--wave-ink')) }
}))

it('all that can be pressed shows where it is pressed until it is let go, and so does a key', async () => {
  await using t = await start()
  const { page } = t
  const colorAt = async (x: number, y: number): Promise<number> => {
    const png = (await page.screenshot({ clip: { x, y, width: 1, height: 1 } })).toString('base64')
    return page.evaluate(async (png) => {
      const canvas = new OffscreenCanvas(1, 1).getContext('2d')!
      canvas.drawImage(await createImageBitmap(new Blob([Uint8Array.from(atob(png), (one) => one.charCodeAt(0))])), 0, 0)
      return canvas.getImageData(0, 0, 1, 1).data.slice(0, 3).reduce((sum, one) => sum + one, 0)
    }, png)
  }
  for (const id of ['place-git', 'new-task', 'project']) {
    const box = (await page.getByTestId(id).boundingBox())!
    await page.mouse.move(box.x + 30, box.y + 12)
    const [far, before] = [box.x + box.width - 6, await colorAt(box.x + box.width - 6, box.y + 6)]
    await page.mouse.down()
    // It stays as long as the button is held, and is seen to the other end of it.
    await page.waitForTimeout(500)
    expect(await waves(t)).toEqual([{ name: id, x: 30, y: 12, reach: Math.ceil(Math.hypot(box.width - 30, box.height - 12)), ink: 15 }])
    expect(Math.abs((await colorAt(far, box.y + 6)) - before), id).toBeGreaterThan(20)
    if (id === 'place-git') await t.shot('pressed')
    await page.mouse.up()
    await soon(() => waves(t)).toEqual([])
    await page.keyboard.press('Escape')
  }
  // Pressed for a moment it is seen nevertheless, and the click counts at once.
  await page.getByTestId('place-code').click()
  expect(await waves(t)).toMatchObject([{ name: 'place-code' }])
  expect(await page.getByTestId('place-code').getAttribute('aria-current')).toBe('page')
  await soon(() => waves(t)).toEqual([])
  // Nothing is left on the button.
  expect(await page.getByTestId('place-code').evaluate((button) => [getComputedStyle(button).backgroundImage, button.getAnimations().length])).toEqual(['none', 0])
  await page.getByTestId('place-home').focus()
  await page.keyboard.down('Enter')
  expect(await waves(t)).toMatchObject([{ name: 'place-home' }])
  await page.keyboard.up('Enter')
  await soon(() => waves(t)).toEqual([])
  // The right button opens a menu: that is no press. Writing in a field is none, either.
  await page.getByTestId('place-git').click({ button: 'right' })
  expect(await waves(t)).toEqual([])
  expect(t.errors).toEqual([])
}, 60_000)

it('rows, tabs, menus, cards and switches show it as well, also while something is being written', async () => {
  await using t = await start()
  const { page } = t
  const press = async (what: Locator, whose = what): Promise<void> => {
    await what.waitFor()
    await soon(() => waves(t)).toEqual([])
    const box = (await what.boundingBox())!
    await page.mouse.move(box.x + 8, box.y + box.height / 2)
    await page.mouse.down()
    // It lasts as long as the button is held.
    await page.waitForTimeout(500)
    const seen = await waves(t)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.ink).toBe(15)
    expect(await whose.evaluate((one) => one.getAnimations({ subtree: true }).filter(({ id }) => id === 'wave').length)).toBe(1)
    await page.mouse.up()
  }
  await page.getByTestId('place-git').click()
  await press(page.getByRole('option', { name: /discounts\.ts/ }).first())
  await press(page.locator('main > header').getByRole('radio', { name: 'History' }))
  await page.getByTestId('project').click()
  await press(page.locator(':popover-open').getByRole('menuitemradio').first())
  // A press that takes the keyboard from a field goes on nevertheless.
  await page.evaluate((args) => window.cosmo.call('popOuts.showInMain', args), [path.join(t.home, 'klinik'), { place: 'design', view: 'diagrams' }])
  await page.getByRole('searchbox').or(page.getByRole('textbox')).first().focus()
  await press(page.getByTestId('diagram-card').first())
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-general').click()
  const row = page.locator('dialog label:has([role=switch])').first()
  const control = row.getByRole('switch')
  const before = await control.getAttribute('aria-checked')
  // The words beside a switch belong to it.
  await press(row, control)
  expect(await control.getAttribute('aria-checked')).not.toBe(before)
  await soon(() => waves(t)).toEqual([])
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
  await show(t, 'klinik', { place: 'design', view: 'diagrams' })
  expect(await choose(t, 'Screens')).toMatchObject({ name: 'Screens', mark: false })
  expect(await choose(t, 'Diagrams')).toMatchObject({ name: 'Diagrams', mark: false })
  await page.getByTestId('place-git').click()
  expect(await waves(t)).toEqual([])
  await show(t, 'klinik', { place: 'design', view: 'diagrams' })
  await page.getByTestId('diagram-card').first().click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Escape')
  await show(t, 'klinik', { place: 'design', view: 'screens', item: 'free-times' })
  await page.getByRole('button', { name: 'Notes and details' }).click()
  await page.getByRole('complementary', { name: 'Notes and details' }).getByRole('button', { name: 'Close' }).click()
  await inspect(t)
  const line = page.getByTestId('diagram-more-fields')
  await line.click()
  await page.locator('[data-fold]').first().waitFor()
  await line.click()
  expect(await page.locator('[data-fold]').count()).toBe(0)
  const { came, went } = await seen()
  expect(went).toEqual([])
  // With a duration of nothing they are over before anything is drawn.
  expect(await page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
  expect(came.filter((one) => one.endsWith('glides'))).toEqual([])
  expect(t.errors).toEqual([])
}, 60_000)
