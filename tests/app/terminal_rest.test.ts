import path from 'node:path'
import { expect, it } from 'vitest'
import type { Pane } from '../../src/core/panes'
import { claude } from './agents'
import { call, git, repository } from './git_tools'
import { launch as launchApp, type TestApp } from './harness'
import { item, soon } from './menu_kit'

const launch = (options: Parameters<typeof launchApp>[0]): Promise<TestApp> => launchApp({ unixShell: true, ...options })

// What is left of the terminals: a new one in a worktree, an agent's own from the menu, lines that are pulled, the keys of a long text, and what a session said long ago.

const MAC = process.platform === 'darwin'
const AGENT = claude(`heard(async (text) => { process.stdout.write('I heard ' + text.length + ' letters\\r\\n> '); say('Heard.'); await endTurn() })`)
interface Shown { tabs: Pane[]; terminals: { id: string; folder: string }[] }
const rootOf = (t: TestApp): string => path.join(t.home, 'shop')
const list = (t: TestApp): Promise<Shown> => t.page.evaluate((root) => new Promise<Shown>((done) => {
  const stop = window.cosmo.open('terminals.list', root, (update) => {
    done((update as { set: Shown }).set)
    setTimeout(() => stop())
  })
}), rootOf(t))
const ready = ({ page }: TestApp, n = 1): Promise<unknown> => page.waitForFunction((n) => document.querySelectorAll('[data-testid=terminal][data-ready]').length === n, n)
const start = (more: Parameters<typeof launch>[0] = {}): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { 'a.ts': 'export {}\n' } }, programs: { claude: AGENT },
  prepare: (home) => {
    repository(path.join(home, 'shop'))
    git(path.join(home, 'shop'), 'worktree', 'add', '-q', '-b', 'fix-cart', path.join(home, 'trees/fix-cart'))
  },
  ...more
})

it('starts one in a worktree, and shows the terminal of an agent from the same menu', async () => {
  await using t = await start()
  const { page } = t
  await call(t, 'sessions.start', rootOf(t), { title: 'Count letters', prompt: 'abcde', placement: 'main' })
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await ready(t)
  const menu = page.getByRole('button', { name: 'New terminal or quick command' })
  await menu.first().click()
  await item(t, 'In worktree').hover()
  await item(t, 'fix-cart').click()
  await soon(async () => (await list(t)).terminals.map(({ folder }) => path.basename(folder))).toEqual(['shop', 'fix-cart'])
  // Its tab moves the button, and an open menu with it: away from the pointer.
  await page.getByTestId('terminals').getByRole('tab').nth(1).waitFor()
  await menu.first().click()
  await item(t, 'Show an agent').hover()
  await item(t, 'Count letters').click()
  await page.getByRole('tab', { name: /Count letters/ }).waitFor()
  await t.shot('terminal-agent-shown')
  expect(t.errors).toEqual([])
})

it('shares the room anew where a line is pulled, and evenly after a double click', async () => {
  await using t = await start()
  const { page } = t
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await ready(t)
  await page.keyboard.press(MAC ? 'Meta+d' : 'Control+Shift+O')
  await ready(t, 2)
  const widths = (): Promise<number[]> => page.locator('[data-pane]').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().width)))
  const [first] = await widths()
  const grip = (await page.getByRole('separator', { name: 'Equalize panes' }).boundingBox())!
  const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 90, y, { steps: 4 })
  await page.mouse.up()
  await soon(async () => Math.abs(Math.max(...await widths()) - first! - 90)).toBeLessThan(4)
  await page.waitForTimeout(200)
  expect(Math.abs(Math.max(...await widths()) - first! - 90)).toBeLessThan(4)
  await page.getByRole('separator', { name: 'Equalize panes' }).dblclick()
  await soon(async () => { const [a, b] = await widths(); return Math.abs(a! - b!) }).toBeLessThan(3)
  expect(t.errors).toEqual([])
})

it('goes through a long text by pages', async () => {
  await using t = await start()
  const { page } = t
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await ready(t)
  await page.keyboard.type('i=0; while [ $i -lt 300 ]; do i=$((i+1)); echo "line $i"; done\n')
  const { terminals: [one] } = await list(t)
  await soon(async () => (await call<string[]>(t, 'terminals.lines', { root: rootOf(t), id: one!.id }, 400)).join('\n')).toContain('line 300')
  await page.waitForTimeout(300)
  // The text is drawn on a canvas: the pictures say whether it moved.
  const look = async (key?: string): Promise<Buffer> => {
    if (key) await page.keyboard.press(key)
    await page.waitForTimeout(250)
    return page.getByTestId('terminal').first().screenshot()
  }
  const end = await look()
  const up = await look('Shift+PageUp')
  await t.shot('terminal-page-up')
  expect(up.equals(end)).toBe(false)
  const further = await look('Shift+PageUp')
  expect(further.equals(up)).toBe(false)
  expect((await look('Shift+PageDown')).equals(further)).toBe(false)
  expect(t.errors).toEqual([])
})

it('still has what a session said whose screen was not kept', async () => {
  await using t = await start({ config: { terminal_history: false } })
  const id = await call<string>(t, 'sessions.start', rootOf(t), { title: 'Count letters', prompt: 'abcde', placement: 'main' })
  await soon(async () => (await call<string[]>(t, 'terminals.lines', { root: rootOf(t), id: `run:${id}` }, 200)).join('\n')).toContain('I heard')
  await call(t, 'sessions.stop', { root: rootOf(t), id })
  await t.page.waitForTimeout(600)
  await t.quit()
  await using again = await launch({ home: t.home, projects: { shop: {} } })
  const { page } = again
  await call(again, 'terminals.showSession', rootOf(t), id, null)
  await page.getByTestId('place-terminals').click()
  await page.getByText('The program ended').first().waitFor()
  await page.getByRole('main').getByText(/I heard \d+ letters/).first().waitFor()
  await again.shot('after-restart')
  expect(again.errors).toEqual([])
})
