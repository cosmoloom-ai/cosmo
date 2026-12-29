import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import type { Pane } from '../../src/core/panes'
import { claude } from './agents'
import { IN_TERMINAL, launch as launchApp, MOD, PWD, shellPath, type TestApp, typeLine } from './harness'

const launch = (options: Parameters<typeof launchApp>[0]): Promise<TestApp> => launchApp({ unixShell: true, ...options })

/** Patient: many tests and other programs can run beside this one. */
const poll: typeof expect.poll = (read, options) => expect.poll(read, { timeout: 8000, ...options })

const PROJECT = { shop: { 'src/cart.ts': 'export const total = 0\nexport const tax = 1\n', 'src/user.ts': 'export {}\n' } }
const MAC = process.platform === 'darwin'

interface Shown {
  tabs: { name?: string; color?: string; pinned?: boolean }[]
  terminals: { id: string; name: string | null; status: string }[]
}
const list = (page: Page, root: string): Promise<Shown> => page.evaluate((root) => new Promise<Shown>((done) => {
  const stop = window.cosmo.open('terminals.list', root, (update) => {
    done((update as { set: Shown }).set)
    setTimeout(() => stop())
  })
}), root)
/** What the terminals have on their screens, as the main process knows it. */
async function screens(page: Page, root: string): Promise<string[]> {
  const { terminals } = await list(page, root)
  return Promise.all(terminals.map(({ id }) => page.evaluate(async (key) => ((await window.cosmo.call('terminals.lines', [key, 200])) as { ok: string[] }).ok.join('\n'), { root, id })))
}
const hasKeyboard = (page: Page): Promise<boolean> => page.evaluate(() => document.activeElement?.closest('[data-testid=terminal]') != null)
const says = async (page: Page, root: string, words: string): Promise<void> => void (await poll(async () => (await screens(page, root)).join('\n'), { timeout: 8000 }).toContain(words))

/** Git Bash loses letters, or changes their places, when they are typed before it shows its first line; it does that without Cosmo too. */
const prompted = (page: Page, root: string): Promise<void> => poll(async () => (await screens(page, root)).every((text) => text.trim() !== ''), { timeout: 8000 }).toBe(true)

/** Forgets what was copied before. */
const keepCopies = (page: Page): Promise<void> => page.evaluate(() => {
  (window as unknown as { copied: string | null }).copied = null
})
const copied = (page: Page): Promise<string | null> => page.evaluate(() => (window as unknown as { copied: string | null }).copied)
/** Everything the window's own terminal shows. */
async function shownText(page: Page): Promise<string> {
  await page.keyboard.press(MAC ? 'Meta+a' : 'Control+Shift+A')
  await page.keyboard.press(MAC ? 'Meta+c' : 'Control+Shift+C')
  // What is copied on Windows has its line ends.
  return ((await copied(page)) ?? '').replaceAll('\r\n', '\n')
}
const paste = (page: Page, text: string): Promise<void> => page.evaluate((text) => {
  const data = new DataTransfer()
  data.setData('text/plain', text)
  document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
}, text)

async function open(t: TestApp): Promise<string> {
  await t.page.getByTestId('place-terminals').click()
  await t.page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await t.page.waitForSelector('[data-testid=terminal][data-ready]')
  await keepCopies(t.page)
  const root = path.join(t.home, 'shop')
  await prompted(t.page, root)
  return root
}

it('opens terminals in tabs and splits, and closes them with a way back', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  const root = await open(t)
  const [tabs, panes] = [page.getByTestId('terminal-tab'), page.getByTestId('terminal')]
  await typeLine(page, 'echo "sum $((40 + 2))"')
  await says(page, root, 'sum 42')

  await page.keyboard.press(MAC ? 'Meta+d' : 'Control+Shift+O')
  await poll(() => panes.count()).toBe(2)
  // It has the keyboard at once, and what is typed while its shell starts arrives (T1).
  if (process.platform === 'win32') await prompted(page, root)
  await typeLine(page, 'echo "second $((1 + 1))"')
  await says(page, root, 'second 2')
  await page.keyboard.press(MAC ? 'Meta+Alt+ArrowLeft' : 'Alt+h')
  await typeLine(page, 'echo "first $((2 + 1))"')
  await says(page, root, 'first 3')

  // One pane fills the tab, and goes back.
  await page.keyboard.press(MAC ? 'Meta+Shift+Enter' : 'Control+Shift+Z')
  await poll(() => panes.count()).toBe(1)
  await page.keyboard.press(MAC ? 'Meta+Shift+Enter' : 'Control+Shift+Z')
  await poll(() => panes.count()).toBe(2)

  // The new-terminal key inside the tabs makes a tab (K7).
  await page.keyboard.press(IN_TERMINAL.newTab)
  await poll(() => tabs.count()).toBe(2)
  await poll(() => panes.count()).toBe(1)

  // A menu gives the keyboard back to the terminal (K2).
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await page.locator('[data-strip] + span button').nth(1).click()
  const item = page.getByRole('menuitem', { name: 'New terminal' }).first()
  const inMenu = (): Promise<boolean> => page.evaluate(() => document.activeElement?.closest('[role=menu]') != null)
  await poll(inMenu).toBe(true)
  await page.keyboard.press('Escape')
  await poll(() => hasKeyboard(page)).toBe(true)
  // Escape closes an open menu, whoever has the keyboard, and the program hears nothing of it (K3): the shell would lose the next letter.
  await page.locator('[data-strip] + span button').nth(1).click()
  await poll(inMenu).toBe(true)
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-testid=terminal] textarea')!.focus())
  await page.keyboard.press('Escape')
  await poll(() => item.count()).toBe(0)
  await typeLine(page, 'echo "third $((9 + 9))"')
  await says(page, root, 'third 18')

  // The last used tab, with Ctrl held.
  await page.keyboard.down('Control')
  await page.keyboard.press('Tab')
  await poll(() => page.getByRole('listbox').count()).toBe(1)
  await page.keyboard.up('Control')
  await poll(() => panes.count()).toBe(2)

  // Closed, and brought back with what was in it.
  await page.keyboard.press(MAC ? 'Meta+w' : 'Control+Shift+W')
  await poll(() => tabs.count()).toBe(1)
  // A toast takes no click in its first moment.
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).click()
  await poll(() => panes.count()).toBe(2)
  expect((await screens(page, root)).join('\n')).toContain('second 2')
  await poll(() => hasKeyboard(page)).toBe(true)

  // A shell that ends takes its pane along; the keyboard goes to the one beside it.
  await page.keyboard.type('exit\n')
  await poll(() => panes.count()).toBe(1)
  await typeLine(page, 'echo "still $((3 + 3))"')
  await says(page, root, 'still 6')
  expect(t.errors).toEqual([])
})

// T20: what the Store installs is no ordinary file, and `which` once took it for none.
it.runIf(process.platform === 'win32')('runs PowerShell, also the one of the Microsoft Store', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true, unixShell: false })
  const { page } = t
  const root = await open(t)
  await page.keyboard.type('"sum $(40 + 2) in $($PSVersionTable.PSVersion.Major)"\n')
  await says(page, root, 'sum 42 in 5')
  const store = path.join(process.env.LOCALAPPDATA!, 'Microsoft/WindowsApps')
  if (!fs.lstatSync(path.join(store, 'pwsh.exe'), { throwIfNoEntry: false })) return
  await t.app.evaluate((_, folder) => void (process.env.PATH += `;${folder}`), store)
  await page.keyboard.press(IN_TERMINAL.newTab)
  await poll(() => page.getByTestId('terminal-tab').count()).toBe(2)
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await page.keyboard.type('"sum $(50 + 2) in $($PSVersionTable.PSVersion.Major)"\n')
  await says(page, root, 'sum 52 in 7')
}, 30_000)

it('names, colours, pins and moves tabs, and has them again after a restart', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  const root = await open(t)
  const tabs = page.getByTestId('terminal-tab')
  await tabs.first().dblclick()
  await page.keyboard.type('Server')
  await page.keyboard.press('Enter')
  await poll(async () => (await list(page, root)).terminals[0]!.name).toBe('Server')
  // The keyboard is in the terminal again (K2).
  await typeLine(page, 'echo "named $((5 + 5))"')
  await says(page, root, 'named 10')

  await page.keyboard.press(IN_TERMINAL.newTab)
  await poll(() => tabs.count()).toBe(2)
  await tabs.nth(1).click({ button: 'right' })
  await page.getByRole('menuitemradio', { name: 'Green' }).click()
  await tabs.nth(1).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await poll(async () => (await list(page, root)).tabs[0]).toMatchObject({ color: 'green', pinned: true })
  await page.keyboard.press(IN_TERMINAL.newTab)
  await poll(() => tabs.count()).toBe(3)

  // Dragged to the front, but never before a pinned one.
  const [from, to] = [(await tabs.nth(2).boundingBox())!, (await tabs.nth(0).boundingBox())!]
  await page.mouse.move(from.x + 30, from.y + 15)
  await page.mouse.down()
  await page.mouse.move(to.x + 8, to.y + 15, { steps: 6 })
  await page.mouse.up()
  await poll(() => tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute('aria-label')))).toEqual(['Terminal 2', 'Terminal 3', 'Server'])
  await t.shot('terminals-tabs')
  expect(t.errors).toEqual([])
  await t.quit()

  await using again = await launch({ projects: PROJECT, home: t.home })
  await again.page.getByTestId('place-terminals').click()
  await poll(() => again.page.getByTestId('terminal-tab').count()).toBe(3)
  // Only the one on screen has started (T5).
  await again.page.waitForSelector('[data-testid=terminal][data-ready]')
  const { terminals, tabs: kept } = await list(again.page, root)
  expect(terminals.filter(({ status }) => status === 'waiting')).toHaveLength(2)
  expect(kept[0]).toMatchObject({ color: 'green', pinned: true })
  expect(again.errors).toEqual([])
})

it('copies, asks before several lines run, finds text and follows links', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  const root = await open(t)
  await page.keyboard.type('for i in $(seq 1 300); do echo "row $i"; done; echo "see src/cart.ts:2"\n')
  await says(page, root, '\nsee src/cart.ts:2')
  await page.waitForTimeout(200)
  const text = await shownText(page)
  expect(text).toContain('row 1\n')
  expect(text).toContain('row 300')

  // The program would run each line: the user is asked first.
  await paste(page, 'echo one\necho two\n')
  const question = page.getByRole('dialog')
  await poll(() => question.count()).toBe(1)
  await t.shot('terminal-paste')
  await page.getByRole('button', { name: 'Paste as one line' }).click()
  await says(page, root, 'echo one echo two')
  await page.keyboard.press('Control+c')

  // Find: the newest first, Enter goes to older ones, and the count follows.
  await page.keyboard.press(IN_TERMINAL.find)
  await page.keyboard.type('row 29')
  const count = page.getByRole('search').getByRole('status')
  await poll(() => count.textContent()).toBe('1 of 11')
  await page.keyboard.press('Enter')
  await poll(() => count.textContent()).toBe('2 of 11')
  await t.shot('terminal-find')
  await page.keyboard.press('Shift+Enter')
  await poll(() => count.textContent()).toBe('1 of 11')
  await page.getByRole('search').getByRole('textbox').fill('row 300')
  await poll(() => count.textContent()).toBe('1 match')
  await page.keyboard.press('Escape')
  await typeLine(page, 'echo "after $((4 + 4))"')
  await says(page, root, 'after 8')

  // A file with a line opens in Code.
  await page.keyboard.type('clear; echo src/cart.ts:2\n')
  await page.waitForTimeout(400)
  const box = (await page.getByTestId('terminal').boundingBox())!
  await page.mouse.move(box.x + 60, box.y + 18)
  await page.waitForTimeout(250)
  await page.keyboard.down(MAC ? 'Meta' : 'Control')
  await page.mouse.move(box.x + 64, box.y + 18)
  await page.mouse.click(box.x + 64, box.y + 18)
  await page.keyboard.up(MAC ? 'Meta' : 'Control')
  await poll(() => page.getByTestId('terminals').count()).toBe(0)
  await poll(() => page.locator('main').textContent()).toContain('cart.ts')
  expect(t.errors).toEqual([])
})

it('selects and copies with the keyboard alone', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  const root = await open(t)
  await page.keyboard.type('clear; echo "alpha beta gamma"\n')
  await says(page, root, 'alpha beta gamma')
  await page.waitForTimeout(200)
  await page.keyboard.press('Control+Shift+Space')
  await poll(() => page.getByText('Copy mode').count()).toBe(1)
  await page.keyboard.type('g0wve')
  await t.shot('terminal-copy-mode')
  await page.keyboard.press('y')
  await poll(() => copied(page)).toBe('beta')
  await poll(() => page.getByText('Copy mode').count()).toBe(0)
  // Its key ends it, too.
  await page.keyboard.press('Control+Shift+Space')
  await poll(() => page.getByText('Copy mode').count()).toBe(1)
  await page.keyboard.press('Control+Shift+Space')
  await poll(() => page.getByText('Copy mode').count()).toBe(0)
  expect(t.errors).toEqual([])
})

it('has a terminal that floats over every page', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page, home } = t
  await page.keyboard.press(`${MOD}+Alt+a`)
  const floating = page.getByTestId('floating')
  await floating.locator('[data-testid=terminal][data-ready]').waitFor()
  await prompted(page, '')
  await typeLine(page, `echo "float $((7 + 1))"; ${PWD}`)
  await says(page, '', 'float 8')
  await says(page, '', shellPath(home))
  await t.shot('terminal-floating')
  // Hidden it goes on, and says so (T18).
  await page.keyboard.press(`${MOD}+Alt+a`)
  await poll(() => floating.count()).toBe(0)
  await page.getByTestId('floating-button').click()
  await floating.locator('[data-testid=terminal][data-ready]').waitFor()
  await page.keyboard.type('exit\n')
  await poll(() => floating.count()).toBe(0)
  expect(await page.getByTestId('floating-button').count()).toBe(0)

  // It came while nobody had the keyboard: the terminal under it has it afterwards (K2).
  const root = await open(t)
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press(`${MOD}+Alt+a`)
  await floating.locator('[data-testid=terminal][data-ready]').waitFor()
  await page.keyboard.press(`${MOD}+Alt+a`)
  await poll(() => floating.count()).toBe(0)
  await poll(() => hasKeyboard(page)).toBe(true)
  await typeLine(page, 'echo "under $((7 + 6))"')
  await says(page, root, 'under 13')
  expect(t.errors).toEqual([])
})

it('shows the terminals in a window of their own and takes them back', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page, app } = t
  const root = await open(t)
  await typeLine(page, 'echo "kept $((8 + 1))"')
  await says(page, root, 'kept 9')
  await page.getByRole('button', { name: 'Terminal actions' }).click()
  const [window] = await Promise.all([app.waitForEvent('window'), page.getByRole('menuitem', { name: 'Open in its own window' }).click()])
  await window.waitForSelector('[data-testid=terminal][data-ready]')
  await poll(() => hasKeyboard(window)).toBe(true)
  await typeLine(window, 'echo "there $((9 + 1))"')
  await says(page, root, 'there 10')
  if (process.env.COSMO_SHOTS) await window.screenshot({ path: path.join(process.env.COSMO_SHOTS, 'terminal-window.png') })
  await t.shot('terminal-popped')
  await page.getByRole('button', { name: 'Bring it back' }).click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await typeLine(page, 'echo "back $((1 + 10))"')
  await says(page, root, 'back 11')
  expect(t.errors).toEqual([])
})

it('takes dropped files and pictures, keeps the place it was scrolled to, and draws images', async () => {
  await using t = await launch({ projects: { shop: { ...PROJECT.shop, "notes for you/it's here.md": 'x' }, other: {} }, trusted: true })
  const { page } = t
  const root = await open(t)
  // Text it does not run: the line waits for the user.
  await page.keyboard.type('stty -echoctl; clear\n')
  const at = await page.getByTestId('terminal').boundingBox()
  const files = [path.join(root, "notes for you/it's here.md"), path.join(root, 'src/cart.ts')]
  const devtools = await page.context().newCDPSession(page)
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await devtools.send('Input.dispatchDragEvent', { type, x: at!.x + 200, y: at!.y + 200, data: { items: [], files, dragOperationsMask: 1 } })
    if (type === 'dragOver') await t.shot('terminal-drop')
  }
  await page.keyboard.type('\x01ls -1 \n')
  await says(page, root, "\n" + files[0]!)

  // A picture without a file of its own gets one.
  await page.getByTestId('terminal').evaluate((box) => {
    const data = new DataTransfer()
    data.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }))
    box.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  })
  await poll(async () => (await screens(page, root)).join('\n').replaceAll('\n', '')).toMatch(/pasted[\\/]picture-[\da-f]{8}\.png/)
  await page.keyboard.type('\x15clear; seq 1 500\n')
  await says(page, root, '\n500')

  // Scrolled up, away to another page and back: the same lines (what comes meanwhile does not move them).
  const box = page.getByTestId('terminal')
  await box.hover()
  await page.mouse.wheel(0, -3000)
  await page.waitForTimeout(300)
  const rows = (): Promise<number> => page.locator('.xterm').evaluate((element) => {
    const slider = element.querySelector<HTMLElement>('.scrollbar.vertical > .slider')!
    return Math.round(parseFloat(slider.style.top))
  })
  const before = await rows()
  expect(before).toBeGreaterThan(20)
  await page.getByTestId('place-home').click()
  await page.getByTestId('place-terminals').click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await page.waitForTimeout(200)
  expect(Math.abs((await rows()) - before)).toBeLessThan(6)

  // Images of the three protocols: a red square of Kitty's, one of iTerm2's, one in Sixel.
  await page.keyboard.type('clear\n')
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
  await page.keyboard.type(`printf '\\e_Gf=100,a=T,c=8,r=4;${png}\\e\\\\\\n\\n\\n\\n\\n\\e]1337;File=inline=1;width=8;height=4:${png}\\a\\n\\ePq#1;2;0;100;0#1!64~-!64~-!64~-!64~\\e\\\\\\n'\n`)
  await page.waitForTimeout(700)
  await t.shot('terminal-images')
  expect(t.errors).toEqual([])
})

it("shows an agent's own terminal: live, beside a shell, and what it said when it ended", async () => {
  await using t = await launch({
    projects: PROJECT, trusted: true,
    programs: { claude: claude(`heard(async (text) => { process.stdout.write('I heard ' + text.length + ' letters\\r\\n> '); say('Heard.'); await endTurn() })`) }
  })
  const { page } = t
  const root = path.join(t.home, 'shop')
  const { ok: run } = (await page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Count letters', prompt: 'abcde', placement: 'main' }]), root)) as { ok: string }
  // A task's page has the talk alone; the terminal of its agent is among the shells.
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Count letters/ }).click()
  await page.getByRole('log', { name: 'Count letters' }).waitFor()
  expect(await page.getByRole('radio', { name: 'Terminal' }).count()).toBe(0)
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: /Count letters/ }).click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await keepCopies(page)
  await poll(() => shownText(page), { timeout: 10_000 }).toContain('I heard')
  await page.getByTestId('terminal').click()
  await page.keyboard.type('123456789\r')
  await poll(() => shownText(page)).toContain('I heard 9 letters')
  await t.shot('session-terminal')

  // Beside a shell.
  await page.keyboard.press(MAC ? 'Meta+d' : 'Control+Shift+O')
  await poll(() => page.getByTestId('terminal').count()).toBe(2)
  await page.waitForTimeout(300)
  await t.shot('session-and-shell')

  // Text from a shell goes into the draft of its message, unsent.
  await page.waitForFunction(() => document.querySelectorAll('[data-testid=terminal][data-ready]').length === 2)
  await page.keyboard.type('clear; echo "error in line $((3 * 7))"\n')
  await says(page, root, 'error in line 21')
  await page.waitForTimeout(150)
  await page.keyboard.press(MAC ? 'Meta+a' : 'Control+Shift+A')
  await page.getByTestId('terminal').last().click({ button: 'right', position: { x: 60, y: 60 } })
  await page.getByRole('menuitem', { name: 'Send to agent' }).hover()
  await page.getByRole('menuitem', { name: /Count letters/ }).click()
  await page.getByText('Added to the message for Count letters').waitFor()

  await page.evaluate((key) => window.cosmo.call('sessions.stop', [key]), { root, id: run })
  await page.getByText('The program ended').first().waitFor()
  await t.shot('session-ended')
  await page.getByRole('button', { name: 'Start again' }).click()
  await page.getByText('The program ended').waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('is rearranged with the mouse and with keys', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true, size: [1000, 680], config: { locale: 'en', theme: 'light', keep_running_in_background: false } })
  const { page } = t
  const root = await open(t)
  const [tabs, panes] = [page.getByTestId('terminal-tab'), page.locator('[data-pane]')]
  const layout = async (): Promise<string> => {
    const { tabs: all, terminals } = await list(page, root)
    const words = (pane: Pane): string => ('terminal' in pane.node ? String(terminals.findIndex(({ id }) => id === (pane.node as { terminal: string }).terminal) + 1)
      : `${pane.node.split.axis}(${pane.node.split.children.map(words).join(' ')})`)
    return all.map((tab) => words(tab as unknown as Pane)).join(' | ')
  }
  const split = MAC ? 'Meta+d' : 'Control+Shift+O'
  await page.keyboard.press(split)
  await poll(layout).toBe('row(1 2)')
  await page.locator('[data-pane]').nth(1).locator('[data-ready]').waitFor()
  await page.keyboard.press(split)
  await poll(layout).toBe('row(1 2 3)')
  await poll(() => panes.count()).toBe(3)

  // A head dragged onto another pane: into its middle they trade places, at an edge it goes beside it.
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, name?: string): Promise<void> => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 })
    await page.mouse.move(to.x, to.y, { steps: 3 })
    if (name) await t.shot(name)
    await page.mouse.up()
  }
  const pane = async (n: number): Promise<{ x: number; y: number; width: number; height: number }> => {
    // What the main process knows the window draws a moment later.
    await page.waitForTimeout(80)
    const { terminals } = await list(page, root)
    return (await page.locator(`[data-pane="${terminals[n - 1]!.id}"]`).boundingBox())!
  }
  const head = async (n: number): Promise<{ x: number; y: number }> => {
    const box = await pane(n)
    return { x: box.x + 60, y: box.y + 14 }
  }
  const middle = async (n: number, across = 0.5, down = 0.5): Promise<{ x: number; y: number }> => {
    const box = await pane(n)
    return { x: box.x + box.width * across, y: box.y + box.height * down }
  }
  await drag(await head(1), await middle(3))
  await poll(layout).toBe('row(3 2 1)')
  await drag(await head(1), await middle(3, 0.5, 0.9), 'terminals-drag')
  await poll(layout).toBe('row(column(3 1) 2)')
  // Into the strip: a tab of its own, also the first of its tab.
  const strip = (await page.getByRole('tablist').boundingBox())!
  await drag(await head(3), { x: strip.x + strip.width - 4, y: strip.y + 15 })
  await poll(layout).toBe('row(1 2) | 3')
  await poll(() => panes.count()).toBe(1)
  // And a tab onto a pane.
  await tabs.first().click()
  await poll(() => panes.count()).toBe(2)
  const last = (await tabs.last().boundingBox())!
  await drag({ x: last.x + 40, y: last.y + 15 }, await middle(2, 0.9))
  await poll(layout).toBe('row(1 2 3)')

  // The line between two panes, and the same width for all again.
  const before = await pane(1)
  await drag({ x: before.x + before.width, y: before.y + 200 }, { x: before.x + before.width - 80, y: before.y + 200 })
  await poll(async () => Math.round(before.width - (await pane(1)).width)).toBeGreaterThan(70)
  await page.getByRole('button', { name: 'Terminal actions' }).click()
  await page.getByRole('menuitem', { name: 'Equalize panes' }).click()
  await poll(async () => Math.abs((await pane(1)).width - (await pane(2)).width) + Math.abs((await pane(2)).width - (await pane(3)).width)).toBeLessThan(3)

  // A name for one pane; the keyboard is in the terminal after it.
  await page.keyboard.press('F2')
  await page.keyboard.type('Logs')
  await page.keyboard.press('Enter')
  await poll(async () => (await list(page, root)).terminals.map(({ name }) => name).filter(Boolean)).toEqual(['Logs'])
  // Find fits a narrow pane.
  await page.keyboard.type('clear; seq 1 40\n')
  await page.waitForTimeout(400)
  await page.keyboard.press(IN_TERMINAL.find)
  await page.keyboard.type('4')
  await page.waitForTimeout(300)
  await t.shot('terminals-narrow')
  await page.keyboard.press('Escape')
  expect(t.errors).toEqual([])
})

it('runs saved commands and commands bound to keys, and says when a shell cannot start', async () => {
  const command = (label: string, line: string) => ({ label, command: line, enter: true })
  await using t = await launch({
    projects: PROJECT, trusted: true,
    prepare: (home) => {
      fs.writeFileSync(path.join(home, 'config/terminal.json'), JSON.stringify({ quick_commands: [command('Say hello', 'echo "hello $((1 + 1))"')] }))
      fs.writeFileSync(path.join(home, 'config/keybindings.json'), JSON.stringify({ version: 1, commands: [{ key: 'Ctrl+Alt+T', command: 'echo "bound $((20 + 1))"', description: 'Tests', type: 'pane' }] }))
    }
  })
  const { page } = t
  const root = path.join(t.home, 'shop')
  // T19: from any page, again and again.
  await page.waitForTimeout(300)
  for (let n = 1; n <= 2; n++) {
    await page.keyboard.press('Control+Alt+t')
    await poll(() => page.getByTestId('terminal-tab').count()).toBe(n)
  }
  await poll(async () => (await screens(page, root)).filter((text) => text.includes('bound 21')).length).toBe(2)
  await page.locator('[data-strip] + span button').nth(1).click()
  await page.getByRole('menuitem', { name: 'Say hello' }).click()
  await says(page, root, 'hello 2')
  await poll(() => page.getByTestId('terminal-tab').count()).toBe(3)

  // Progress, a title and a bell of a terminal nobody looks at.
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await page.keyboard.type(`sleep 1; printf '\\e]0;Build\\a\\e]9;4;1;60\\a\\a'\n`)
  await page.getByTestId('terminal-tab').first().click()
  await page.getByTestId('terminal-tab').getByText('Build').waitFor()
  await page.waitForTimeout(300)
  await t.shot('terminals-marks')

  // A shell that is not there: the pane says so, and can be tried again.
  const useShell = (change: object): Promise<unknown> => page.evaluate((change) => window.cosmo.call('terminalSettings.set', [change]), change)
  await useShell({ shell: 'custom', custom_shell: path.join(root, 'no-shell') })
  await page.keyboard.press(IN_TERMINAL.newTab)
  const again = page.getByRole('button', { name: 'Try again' })
  await again.waitFor()
  await t.shot('terminal-failed')
  await useShell({ shell: 'system' })
  await again.click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await typeLine(page, 'echo "works $((5 + 4))"')
  await says(page, root, 'works 9')
  // A folder that is gone.
  await page.evaluate((root) => window.cosmo.call('terminals.open', [root, { folder: `${root}/not-here` }]), root)
  expect(t.errors).toEqual([])
})

it('goes on in the background core while Cosmo is closed', async () => {
  const kept = { keep_running_in_background: true }
  await using t = await launch({ projects: PROJECT, trusted: true, config: kept })
  const { page } = t
  const root = await open(t)
  await page.keyboard.type('WORD=kept; echo "$WORD $((6 + 6))"\n')
  await says(page, root, 'kept 12')
  // Not `close`: that waits until nobody has the app's output open any more, and the core has.
  await quit(t, 'app.quit')

  await using again = await launch({ projects: PROJECT, home: t.home, config: kept })
  await again.page.getByTestId('place-terminals').click()
  await again.page.waitForSelector('[data-testid=terminal][data-ready]')
  await typeLine(again.page, 'echo "still $WORD"')
  await says(again.page, root, 'still kept')
  await says(again.page, root, 'kept 12')
  expect(again.errors).toEqual([])
  // Nothing may stay behind: the core ends with what runs in it.
  await quit(again, 'app.quitCompletely')
})

const quit = async ({ app, page }: TestApp, how: 'app.quit' | 'app.quitCompletely'): Promise<void> => {
  const ended = new Promise((done) => app.process().once('exit', done))
  await page.evaluate((how) => void window.cosmo.call(how, []), how)
  if (how === 'app.quitCompletely') await page.evaluate(() => new Promise<void>((done) => {
    // Asked once more, as the core still runs something.
    const stop = window.cosmo.open('app.quitting', 'all', (update) => {
      if (!('set' in update) || !update.set) return
      void window.cosmo.call('app.answerQuit', ['completely'])
      done()
      setTimeout(() => stop())
    })
  }))
  await ended
}

it('shows the terminal of an agent that leaves no record of what it says in place of the talk', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true, programs: { aider: `process.stdout.write('I am all terminal\\r\\n> '); process.stdin.resume()` } })
  const { page } = t
  const root = path.join(t.home, 'shop')
  await page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Old school', prompt: 'Hello', placement: 'main', plain: true, seat: { role: 'lead', agent: 'aider', model: 'default', effort: 'default', permission: 'cli', instructions: '' } }]), root)
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Old school/ }).click()
  await page.getByRole('main').locator('[data-testid=terminal][data-ready]').waitFor()
  await keepCopies(page)
  await poll(() => shownText(page), { timeout: 10_000 }).toContain('I am all terminal')
  expect(await page.getByRole('log').count()).toBe(0)
  expect(t.errors).toEqual([])
})
