import fs from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { expect, it } from 'vitest'
import type { Pane } from '../../src/core/panes'
import { connectedScript } from '../core/orchestrator/connected_agent'
import { call } from './git_tools'
import { launch as launchApp, MOD, PWD, shellPath, type TestApp, unixCommand } from './harness'
import { item, outside, soon } from './menu_kit'

const launch = (options: Parameters<typeof launchApp>[0]): Promise<TestApp> => launchApp({ unixShell: true, ...options })

// What the menus and keys of the terminals do beside the usual: each thing once, as a person reaches it.

const MAC = process.platform === 'darwin'
const PROJECT = { shop: { 'src/cart.ts': 'export const cart = 1\nexport const total = 2\n' }, tags: { 'a.txt': 'a\n' } }

interface Shown {
  tabs: { name?: string; pinned?: boolean }[]
  terminals: { id: string; name: string | null; folder: string }[]
}
const rootOf = (t: TestApp): string => path.join(t.home, 'shop')
const list = (t: TestApp, root = rootOf(t)): Promise<Shown> => t.page.evaluate((root) => new Promise<Shown>((done) => {
  const stop = window.cosmo.open('terminals.list', root, (update) => {
    done((update as { set: Shown }).set)
    setTimeout(() => stop())
  })
}), root)
async function screens(t: TestApp, root = rootOf(t)): Promise<string> {
  const { terminals } = await list(t, root)
  return (await Promise.all(terminals.map(({ id }) => call<string[]>(t, 'terminals.lines', { root, id }, 200)))).map((lines) => lines.join('\n')).join('\n')
}
/** How the terminals stand: `row(1 2) | 3`, by the order they were made in. */
async function layout(t: TestApp, root = rootOf(t)): Promise<string> {
  const { tabs, terminals } = await list(t, root)
  const words = (pane: Pane): string => ('terminal' in pane.node ? String(terminals.findIndex(({ id }) => id === (pane.node as { terminal: string }).terminal) + 1)
    : `${pane.node.split.axis}(${pane.node.split.children.map(words).join(' ')})`)
  return tabs.map((tab) => words(tab as unknown as Pane)).join(' | ')
}
const ready = ({ page }: TestApp): Promise<unknown> => page.waitForSelector('[data-testid=terminal][data-ready]')
async function open(t: TestApp): Promise<void> {
  await t.page.getByTestId('place-terminals').click()
  await t.page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await ready(t)
}
const run = async (t: TestApp, line: string, says: string): Promise<void> => {
  await t.page.keyboard.type(`${line}\n`)
  await soon(() => screens(t)).toContain(says)
  // What the core has the window draws a moment later.
  await t.page.waitForTimeout(200)
}
/** The menu of the terminal, where `row` is. */
const menu = async ({ page }: TestApp, row = 5, column = 6): Promise<void> => {
  const box = (await page.getByTestId('terminal').first().boundingBox())!
  await page.mouse.move(box.x + 8 + column * 8, box.y + 10 + row * 17)
  await page.waitForTimeout(250)
  await page.mouse.click(box.x + 8 + column * 8, box.y + 10 + row * 17, { button: 'right' })
}
const key = (mac: string, other: string): string => (MAC ? mac : other)

it('opens what a terminal showed in the editor the user named, beside it', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const done = await outside(t)
  // Stands in for an editor: it shows the file and stays.
  await t.app.evaluate((_, editor) => void (process.env.EDITOR = editor), `${unixCommand('tail')} -f`)
  await open(t)
  await run(t, 'clear; echo "one $((1 + 1))"', 'one 2')
  await menu(t)
  await item(t, 'More').hover()
  await item(t, 'Edit scrollback').click()
  await soon(() => layout(t)).toBe('row(1 2)')
  const { terminals } = await list(t)
  await soon(() => call<string[]>(t, 'terminals.lines', { root: rootOf(t), id: terminals[1]!.id }, 200)).toContain('one 2')
  expect(await done()).toEqual([])
})

it('does with what is on the screen what the menu offers', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  const done = await outside(t)
  await open(t)
  await run(t, 'clear; echo "one $((1 + 1))"', 'one 2')
  await menu(t)
  await t.shot('terminal-menu')
  await item(t, 'Select all').click()
  await menu(t)
  await item(t, /^Copy/).click()
  await soon(() => t.copied()).toContain('one 2')
  await menu(t)
  await item(t, 'More').hover()
  await item(t, 'Copy context').click()
  await soon(() => t.copied()).toMatch(/^one 2\n/)
  await menu(t)
  await item(t, 'More').hover()
  await item(t, 'Edit scrollback').click()
  await page.getByText('Opened in another app').waitFor()
  const [opened] = await done()
  expect(fs.readFileSync(opened!.replace(/^opened /, ''), 'utf8')).toContain('one 2')
  await page.evaluate(() => navigator.clipboard.writeText('echo "pasted $((2 + 3))"'))
  await menu(t)
  await item(t, /^Paste/).click()
  await soon(() => screens(t)).toContain('echo "pasted')
  await run(t, '', 'pasted 5')
  // A menu that is closed again leaves the keyboard where it was.
  await menu(t)
  await item(t, /^Clear/).waitFor()
  await page.keyboard.press('Escape')
  await item(t, /^Clear/).waitFor({ state: 'detached' })
  await run(t, 'echo "still $((3 + 3))"', 'still 6')
  await menu(t)
  await item(t, /^Clear/).click()
  await soon(() => screens(t)).not.toContain('pasted 5')
  // A program that left the screen in a state of its own, here with lines in place of letters: all is as at the start.
  await run(t, `printf '\\e(0'; echo "aaa $((3 + 4))"`, '▒▒▒ 7')
  await menu(t)
  await item(t, 'More').hover()
  await item(t, 'Reset terminal').click()
  await run(t, 'echo "again $((4 + 4))"', 'again 8')
  expect(t.errors).toEqual([])
})

it('opens and copies the links, files and sessions it shows', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  const done = await outside(t)
  await open(t)
  await run(t, `clear; echo https://example.com/a; echo src/cart.ts:2; echo "row $((1 + 2))"`, 'row 3')
  await menu(t, 0)
  await t.shot('terminal-link-menu')
  await item(t, 'Copy link').click()
  await soon(() => t.copied()).toBe('https://example.com/a')
  await menu(t, 0)
  await item(t, 'Open link').click()
  await soon(async () => (await done()).length + await page.getByTestId('place-browser').getAttribute('aria-current').then((now) => (now ? 1 : 0))).toBe(1)
  await page.getByTestId('place-terminals').click()
  await ready(t)
  await page.waitForTimeout(200)
  await menu(t, 1)
  await item(t, 'Copy path').click()
  await soon(() => t.copied()).toContain('src/cart.ts')
  await menu(t, 1)
  await item(t, 'Open file').click()
  await page.getByTestId('code-tab').filter({ hasText: 'cart.ts' }).waitFor()
  expect(t.errors).toEqual([])
})

it('moves panes and tabs with the keys and their menus', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page, home } = t
  await call(t, 'workspaces.open', path.join(home, 'tags')).catch(() => {})
  await page.getByTestId('place-terminals').waitFor()
  await open(t)
  const root = await page.evaluate(() => null).then(async () => ((await list(t)).terminals.length ? rootOf(t) : path.join(home, 'tags')))
  const now = () => layout(t, root)
  await page.keyboard.press(key('Meta+d', 'Control+Shift+O'))
  await soon(now).toBe('row(1 2)')
  await page.locator('[data-pane]').nth(1).locator('[data-ready]').waitFor()
  await page.keyboard.press(key('Meta+Shift+d', 'Control+Shift+E'))
  await soon(now).toBe('row(1 column(2 3))')
  await page.locator('[data-pane]').nth(2).locator('[data-ready]').waitFor()

  // The keyboard is in the third one: it trades places, takes more room, and goes round.
  await page.keyboard.press(key('Meta+Alt+Shift+ArrowUp', 'Alt+Shift+K'))
  await soon(now).toBe('row(1 column(3 2))')
  const width = async (): Promise<number> => Math.round((await page.locator('[data-pane]').first().boundingBox())!.width)
  const before = await width()
  await page.keyboard.press(key('Meta+Control+ArrowLeft', 'Control+Alt+ArrowLeft'))
  await soon(width).not.toBe(before)
  const focused = (): Promise<string | null> => page.evaluate(() => document.activeElement?.closest('[data-pane]')?.getAttribute('data-pane') ?? null)
  const ids = (await list(t, root)).terminals.map(({ id }) => id)
  expect(await focused()).toBe(ids[2])
  await page.keyboard.press(key('Meta+Control+]', 'Control+Alt+]'))
  await soon(focused).toBe(ids[1])
  await page.keyboard.press(key('Meta+Control+]', 'Control+Alt+]'))
  await soon(focused).toBe(ids[0])
  await page.keyboard.press(key('Meta+Control+[', 'Control+Alt+['))
  await soon(focused).toBe(ids[1])

  // Its menu: into a tab of its own, and into another one.
  const on = async (n: number, ...steps: (string | RegExp)[]): Promise<void> => {
    await page.locator(`[data-pane="${ids[n - 1]}"]`).getByTestId('terminal').click({ button: 'right', position: { x: 90, y: 90 } })
    for (const step of steps.slice(0, -1)) await item(t, step).hover()
    await item(t, steps.at(-1)!).click()
  }
  await on(2, /^Move$/, 'Go to last pane')
  await soon(focused).toBe(ids[0])
  await on(2, /^Move$/, 'Move to a new tab')
  await soon(now).toBe('row(1 3) | 2')
  await page.locator('[data-strip]').getByTestId('terminal-tab').first().click()
  await page.locator(`[data-pane="${ids[2]}"] [data-ready]`).waitFor()
  await on(3, /^Move$/, /^Move into/)
  await soon(now).toBe('1 | row(2 3)')
  await on(3, 'Expand pane')
  await soon(() => page.locator('[data-pane]').count()).toBe(1)
  await on(3, 'Show all panes')
  await soon(() => page.locator('[data-pane]').count()).toBe(2)

  // The tabs' own menu and keys.
  const tabs = page.getByTestId('terminal-tab')
  await page.keyboard.press(`${MOD}+Shift+]`)
  await soon(focused).toBe(ids[0])
  await page.keyboard.press(`${MOD}+Shift+[`)
  await soon(async () => [ids[1], ids[2]].includes(await focused() ?? '')).toBe(true)
  await tabs.first().click({ button: 'right' })
  await t.shot('terminal-tab-menu')
  await item(t, 'Copy tab ID').click()
  await soon(() => t.copied()).toBe(`cosmoTabId: ${ids[0]}`)
  await tabs.first().click({ button: 'right' })
  await item(t, 'Split down').click()
  await soon(now).toBe('column(1 4) | row(2 3)')
  await tabs.first().click({ button: 'right' })
  await item(t, 'Close other tabs').click()
  await soon(() => tabs.count()).toBe(1)
  await tabs.first().click({ button: 'middle' })
  await soon(() => tabs.count()).toBe(0)
  expect(t.errors).toEqual([])
})

it('takes a terminal to another project, starts one in a chosen folder, and finds from the empty page', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true, prefs: { sidebar: {} } })
  const { page, home, app } = t
  await app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })), path.join(home, 'tags'))
  await page.getByTestId('place-terminals').click()
  // "/" finds a file without a terminal.
  await page.getByPlaceholder('Search sessions and files').waitFor()
  await page.keyboard.press('/')
  await page.keyboard.type('cart')
  await page.getByRole('button', { name: /cart\.ts/ }).waitFor()
  await t.shot('terminal-landing')
  await page.keyboard.press('Enter')
  await page.getByTestId('code-tab').filter({ hasText: 'cart.ts' }).waitFor()
  await page.getByTestId('place-terminals').click()
  await page.getByRole('button', { name: 'Other ways' }).click()
  await item(t, 'Choose a folder').click()
  await ready(t)
  await page.getByTestId('terminal').click()
  await run(t, PWD, shellPath(path.join(home, 'tags')))
  expect(t.errors).toEqual([])
})

it('goes through what was said with the keys of copy mode', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  await open(t)
  await run(t, 'clear; for i in $(seq 1 200); do echo "line $i"; done', 'line 200')
  const start = async (): Promise<void> => {
    await page.keyboard.press('Control+Shift+Space')
    await page.getByText('Copy mode').waitFor()
  }
  const copied = async (keys: string[]): Promise<string> => {
    await start()
    for (const one of keys) await page.keyboard.press(one)
    await page.keyboard.press('y')
    await page.getByText('Copy mode').waitFor({ state: 'detached' })
    return (await t.copied()).trim()
  }
  const line = (text: string): number => Number(/line (\d+)/.exec(text)![1])
  const last = line(await copied(['k', 'V']))
  const half = line(await copied(['k', 'Control+u', 'V']))
  const page1 = line(await copied(['k', 'Control+b', 'V']))
  expect(last).toBe(200)
  expect(half).toBeLessThan(last)
  expect(page1).toBeLessThan(half)
  expect(line(await copied(['k', 'Control+b', 'Control+b', 'Control+f', 'Control+d', 'V']))).toBeGreaterThan(page1)
  expect(await copied(['g', 'j', 'j', 'v', 'j', '$'])).toMatch(/^line \d+\r?\nline \d+$/)
  // Escape first gives up the selection, then copy mode; q ends it at once.
  await start()
  const hint = page.getByRole('status').filter({ hasText: /Copy mode|Selecting/ })
  await page.keyboard.press('v')
  await soon(() => hint.textContent()).toMatch(/^Selecting/)
  await page.keyboard.press('Escape')
  await soon(() => hint.textContent()).toMatch(/v select/)
  await page.keyboard.press('Escape')
  await page.getByText('Copy mode').waitFor({ state: 'detached' })
  await start()
  await page.keyboard.press('q')
  await page.getByText('Copy mode').waitFor({ state: 'detached' })
  await run(t, 'echo "typed $((5 + 5))"', 'typed 10')
  expect(t.errors).toEqual([])
})

/** Kitty's way to send a picture: raw pixels, packed; `more` are its keys. */
const kitty = (more: string, [r, g, b]: [number, number, number], size = 8): string =>
  `\x1b_G${more},f=24,s=${size},v=${size},o=z,q=2;${deflateSync(Buffer.from(Array.from({ length: size * size }, () => [r, g, b]).flat())).toString('base64')}\x1b\\`

it('draws raw pictures, ones that move, and ones that stand in the text', async () => {
  const cell = (row: string, column: string): string => `\u{10EEEE}${row}${column}`
  const [zero, one, two, three] = ['\u0305', '\u030D', '\u030E', '\u0310']
  const files = {
    'still.bin': `\x1b[H\x1b[2J${kitty('a=T,i=5,c=10,r=4', [0, 200, 0])}\n\n\n\n\n\nstill shown\n`,
    // Two pictures of one, a tenth of a second each, again and again.
    'moving.bin': `\x1b[H\x1b[2J${kitty('a=T,i=7,c=10,r=4', [220, 0, 0])}${kitty('a=f,i=7,z=150', [0, 0, 220])}\x1b_Ga=a,i=7,r=1,z=150,q=2\x1b\\\x1b_Ga=a,i=7,s=3,v=1,q=2\x1b\\\n\n\n\n\n\nmoving shown\n`,
    'text.bin': `\x1b[H\x1b[2J${kitty('a=T,U=1,i=9,c=4,r=2', [200, 0, 200])}\x1b[38;5;9m${[zero, one].map((row) => [zero, one, two, three].map((column) => cell(row!, column!)).join('')).join('\n')}\x1b[39m\n\ntext shown\n`
  }
  await using t = await launch({ projects: { shop: { 'a.txt': 'a\n' } }, trusted: true, prepare: (home) => { for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(home, 'shop', name), bytes) } })
  const { page } = t
  await open(t)
  /** How many points of the pictures have a colour. */
  const points = (color: [number, number, number]): Promise<number> => page.evaluate(([r, g, b]) => {
    let n = 0
    for (const canvas of document.querySelectorAll<HTMLCanvasElement>('[data-testid=terminal] canvas')) {
      const data = canvas.width ? canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data : undefined
      for (let i = 0; data && i < data.length; i += 4) if (data[i] === r && data[i + 1] === g && data[i + 2] === b && data[i + 3] === 255) n++
    }
    return n
  }, color)
  await run(t, 'cat still.bin', 'still shown')
  await soon(() => points([0, 200, 0])).toBeGreaterThan(500)
  await t.shot('terminal-raw-picture')
  await run(t, 'cat moving.bin', 'moving shown')
  for (let n = 0; n < 2; n++) {
    await soon(() => points([220, 0, 0])).toBeGreaterThan(500)
    await soon(() => points([0, 0, 220])).toBeGreaterThan(500)
  }
  await run(t, 'cat text.bin', 'text shown')
  await soon(() => points([200, 0, 200])).toBeGreaterThan(300)
  await t.shot('terminal-text-picture')
  expect(t.errors).toEqual([])
})

it('makes the floating terminal larger, and it stays so', async () => {
  await using t = await launch({ projects: PROJECT, trusted: true })
  const { page } = t
  const floating = page.getByTestId('floating')
  const size = async (): Promise<[number, number]> => { const box = (await floating.boundingBox())!; return [Math.round(box.width), Math.round(box.height)] }
  await page.keyboard.press(`${MOD}+Alt+a`)
  await floating.locator('[data-ready]').waitFor()
  await page.waitForTimeout(400)
  const [width] = await size()
  // One grip is above it, one at its side.
  const grip = (await floating.getByRole('separator', { name: 'Size of the floating terminal' }).last().boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x - 100, grip.y + grip.height / 2, { steps: 4 })
  await page.mouse.up()
  await soon(async () => (await size())[0]).toBeGreaterThan(width + 80)
  const larger = await size()
  await floating.getByRole('button', { name: 'Fill the window' }).click()
  await page.waitForTimeout(300)
  expect((await size())[0]).toBeGreaterThan(larger[0])
  await t.shot('terminal-floating-wide')
  await floating.getByRole('button', { name: 'Smaller again' }).click()
  await soon(size).toEqual(larger)
  await floating.getByRole('button', { name: 'New terminal', exact: true }).click()
  await soon(() => floating.getByRole('tab').count()).toBe(2)
  await floating.getByRole('button', { name: /^Hide floating terminal/ }).click()
  await floating.waitFor({ state: 'detached' })
  await page.keyboard.press(`${MOD}+Alt+a`)
  await floating.waitFor()
  await page.waitForTimeout(400)
  expect(await size()).toEqual(larger)
  expect(t.errors).toEqual([])
})

it('takes a directly connected agent into its terminal, and keeps what one said that has ended', async () => {
  await using t = await launch({ connected: true, trusted: true, projects: PROJECT, programs: { claude: connectedScript() } })
  const { page } = t
  const root = rootOf(t)
  const id = await call<string>(t, 'sessions.start', root, { title: 'Tidy the cart', prompt: 'hello there', placement: 'main', seat: { agent: 'claude_code', model: 'default', effort: 'default', permission: 'cli' } })
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Tidy the cart/ }).click()
  await page.getByRole('log', { name: 'Tidy the cart' }).getByText('heard hello there').waitFor({ timeout: 20_000 })
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: /Tidy the cart/ }).click()
  await page.getByText('Cosmo is connected to Claude Code directly').waitFor()
  await t.shot('terminal-connected')
  await page.getByRole('button', { name: 'Continue in the terminal' }).click()
  await ready(t)
  await soon(() => call<string[]>(t, 'terminals.lines', { root, id: `run:${id}` }, 200).then((lines) => lines.join('\n'))).toContain('IN TERMINAL')
  await call(t, 'sessions.stop', { root, id })
  await page.getByText('The program ended').first().waitFor()
  expect(t.errors).toEqual([])
})
