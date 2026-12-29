import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { call } from './git_tools'
import { IN_TERMINAL, launch as launchApp, MOD, type TestApp, typeLine } from './harness'
import { item, soon } from './menu_kit'

const launch = (options: Parameters<typeof launchApp>[0]): Promise<TestApp> => launchApp({ unixShell: true, ...options })

// Pictures given to a terminal, saved commands from its menu, colours of another terminal, and finding while a program goes on writing.

const MAC = process.platform === 'darwin'
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
const THEME = (name: string, background: string): string => `name: ${name}
background: '${background}'
foreground: '#eeeeee'
accent: '#00c2ff'
terminal_colors:
  normal: { black: '#111111', red: '#ff0000', green: '#12d312', yellow: '#ffff00', blue: '#0000ff', magenta: '#ff00ff', cyan: '#00ffff', white: '#ffffff' }
  bright: { black: '#222222', red: '#ff5555', green: '#55ff55', yellow: '#ffff55', blue: '#5555ff', magenta: '#ff55ff', cyan: '#55ffff', white: '#fefefe' }
`
const rootOf = (t: TestApp): string => path.join(t.home, 'shop')
const ready = ({ page }: TestApp): Promise<unknown> => page.waitForSelector('[data-testid=terminal][data-ready]')
async function open(t: TestApp): Promise<void> {
  await t.page.getByTestId('place-terminals').click()
  await t.page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await ready(t)
}
async function screens(t: TestApp, root = rootOf(t)): Promise<string> {
  const { terminals } = await t.page.evaluate((root) => new Promise<{ terminals: { id: string }[] }>((done) => {
    const stop = window.cosmo.open('terminals.list', root, (update) => {
      done((update as { set: { terminals: { id: string }[] } }).set)
      setTimeout(() => stop())
    })
  }), root)
  return (await Promise.all(terminals.map(({ id }) => call<string[]>(t, 'terminals.lines', { root, id }, 200)))).map((lines) => lines.join('\n')).join('\n')
}
const menu = async ({ page }: TestApp, at = 0): Promise<void> => {
  const box = (await page.getByTestId('terminal').nth(at).boundingBox())!
  await page.mouse.click(box.x + 60, box.y + box.height - 40, { button: 'right' })
}

it('takes a picture from the clipboard, keeps it, and shows it again', async () => {
  await using t = await launch({ projects: { shop: { 'a.txt': 'a\n' } }, trusted: true })
  const { page } = t
  await t.app.evaluate(({ shell }) => {
    Object.assign(shell, { openPath: async (file: string) => ((globalThis as { opened?: string }).opened = file, '') })
  })
  await open(t)
  await page.evaluate((png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
    Object.assign(navigator.clipboard, { readText: async () => '', read: async () => [new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })] })
  }, PIXEL)
  await page.keyboard.type('echo ')
  await menu(t)
  await item(t, 'Paste').click()
  // Its path is on the line, the picture is a file of the project's own folder.
  await soon(async () => (await screens(t)).replace(/\n/g, '')).toMatch(/echo .*pasted[\\/]picture-[0-9a-f]{8}\.png/)
  await page.locator('[data-tip="Pictures given to this terminal"]').click()
  await t.shot('terminal-pictures')
  await page.getByRole('menuitem', { name: /^picture-/ }).click()
  await soon(() => t.app.evaluate(() => (globalThis as { opened?: string }).opened ?? '')).toMatch(/picture-[0-9a-f]{8}\.png$/)
  const file = await t.app.evaluate(() => (globalThis as { opened?: string }).opened!)
  expect(fs.readFileSync(file).toString('base64')).toBe(PIXEL)
  // With another beside it, it is that pane's own.
  await page.getByRole('button', { name: /^Split right/ }).first().click()
  await soon(() => page.locator('[data-testid=terminal][data-ready]').count()).toBe(2)
  await soon(() => page.locator('[data-tip="Pictures given to this terminal"]').count()).toBe(1)
  expect(t.errors).toEqual([])
})

it('runs a saved command where its menu was opened, and one of the floating terminal is named and expanded', async () => {
  await using t = await launch({
    projects: { shop: { 'a.txt': 'a\n' } }, trusted: true,
    prepare: (home) => fs.writeFileSync(path.join(home, 'config/terminal.json'), JSON.stringify({ quick_commands: [{ label: 'Say hello', command: 'echo "hello $((1 + 1))"', enter: true }, { label: '', command: 'echo only-typed', enter: false }] }))
  })
  const { page } = t
  await open(t)
  await menu(t)
  await item(t, 'Quick commands').hover()
  await t.shot('terminal-quick-menu')
  await page.getByRole('menuitem', { name: 'Say hello' }).click()
  await soon(() => screens(t)).toContain('hello 2')
  expect(await page.getByTestId('terminal-tab').count()).toBe(1)
  await menu(t)
  await item(t, 'Quick commands').hover()
  await page.getByRole('menuitem', { name: 'echo only-typed' }).click()
  await soon(() => screens(t)).toContain('echo only-typed')
  expect((await screens(t)).split('only-typed')).toHaveLength(2)

  // The floating one: a pane is expanded and named like any other.
  const floating = page.getByTestId('floating')
  await page.keyboard.press(`${MOD}+Alt+a`)
  await floating.locator('[data-ready]').waitFor()
  await page.keyboard.press(IN_TERMINAL.split)
  await soon(() => floating.locator('[data-ready]').count()).toBe(2)
  await t.shot('terminal-floating-split')
  await floating.getByRole('button', { name: 'Expand pane' }).last().click()
  await floating.getByRole('button', { name: 'Show all panes' }).waitFor()
  await soon(() => floating.locator('[data-ready]').filter({ visible: true }).count()).toBe(1)
  await floating.getByRole('button', { name: 'Show all panes' }).click()
  await soon(() => floating.locator('[data-ready]').filter({ visible: true }).count()).toBe(2)
  await floating.getByRole('tab').first().click({ button: 'right' })
  await item(t, 'Rename').click()
  await page.keyboard.type('Notes')
  await page.keyboard.press('Enter')
  await floating.getByRole('tab', { name: /Notes/ }).waitFor()
  // The keyboard is in the terminal again.
  await typeLine(page, 'echo "typed $((3 + 4))"')
  await soon(() => screens(t, '')).toContain('typed 7')
  expect(t.errors).toEqual([])
})

it('takes the colours of a theme file, shows them, and gives them up again', async () => {
  await using t = await launch({ projects: { shop: { 'a.txt': 'a\n' } }, trusted: true })
  const { page } = t
  const files = [['ocean.yaml', THEME('Ocean', '#001933')], ['sand.yaml', THEME('Sand', '#332a10')]].map(([name, text]) => {
    const file = path.join(t.home, name!)
    fs.writeFileSync(file, text!)
    return file
  })
  await t.app.evaluate(({ dialog }, files) => {
    Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: files }) })
  }, files)
  await open(t)
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-terminal').click()
  await page.getByRole('button', { name: 'Import from' }).click()
  await item(t, 'Theme file…').click()
  await page.getByText(/2 themes imported|Ocean|Sand/).first().waitFor()
  await t.shot('terminal-themes')
  await page.getByRole('button', { name: 'Theme', exact: true }).click()
  await page.getByRole('menuitemradio', { name: 'Ocean' }).click()
  await t.shot('terminal-theme-ocean')
  const [trash, picker] = await Promise.all([page.getByRole('button', { name: 'Remove Ocean' }), page.getByRole('button', { name: 'Theme', exact: true })].map(async (one) => (await one.boundingBox())!))
  expect(Math.abs(trash!.y + trash!.height / 2 - picker!.y - picker!.height / 2)).toBeLessThan(2)
  await page.keyboard.press('Escape')
  const ground = (): Promise<string> => page.getByTestId('terminal').first().evaluate((box) => {
    for (let at: Element | null = box.querySelector('.xterm-viewport, .xterm') ?? box; at; at = at.parentElement) {
      const color = getComputedStyle(at).backgroundColor
      if (color !== 'rgba(0, 0, 0, 0)') return color
    }
    return ''
  })
  await soon(ground).toBe('rgb(0, 25, 51)')
  await t.shot('terminal-in-ocean')
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-terminal').click()
  await page.getByRole('button', { name: 'Remove Ocean' }).click()
  await page.getByRole('button', { name: 'Theme', exact: true }).getByText('Cosmo').waitFor()
  await page.keyboard.press('Escape')
  await soon(ground).not.toBe('rgb(0, 25, 51)')
  expect(t.errors).toEqual([])
})

it('finds and copies while a program goes on writing', async () => {
  await using t = await launch({ projects: { shop: { 'a.txt': 'a\n' } }, trusted: true })
  const { page } = t
  await open(t)
  await page.keyboard.type('i=0; while [ $i -lt 400 ]; do i=$((i+1)); echo "row $i"; [ $((i % 10)) = 0 ] && echo "ten $i"; sleep 0.02; done\n')
  await soon(() => screens(t)).toContain('ten 20')
  await page.keyboard.press(MAC ? 'Meta+f' : 'Control+Shift+f')
  await page.keyboard.type('ten')
  const count = page.getByText(/^\d+ (of|\/) \d+$/).first()
  await count.waitFor()
  const total = async (): Promise<number> => Number(/(\d+)\D*$/.exec((await count.textContent())!)![1])
  const first = await total()
  await soon(total).toBeGreaterThan(first + 3)
  await t.shot('terminal-find-live')
  await page.keyboard.press('Escape')

  // Copy mode stays at the line it is at, though the text moves on under it.
  await page.keyboard.press('Control+Shift+Space')
  await page.getByText('Copy mode').waitFor()
  await page.keyboard.press('V')
  await page.waitForTimeout(800)
  await page.keyboard.press('y')
  const copied = (await t.copied()).trim()
  expect(copied).toMatch(/^(row|ten) \d+$/)
  expect(t.errors).toEqual([])
})
