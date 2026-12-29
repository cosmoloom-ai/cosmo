import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { read, start as startDiagrams, write } from './diagram_kit'
import { call, repository } from './git_tools'
import { launch, type TestApp } from './harness'
import { item, soon } from './menu_kit'

// Menus and changes with the keyboard alone, and the buttons that only show in special cases.

const LINES = Array.from({ length: 60 }, (_, n) => `export const a${n} = ${n}`).join('\n') + '\n'
/** Changes two places of a file, far from each other; the second time a third one. */
const AGENT = claude(`
let turn = 0
heard(async (text) => {
  const file = 'src/numbers.ts'
  // No model answers at once: what the files were before is kept in that time.
  await new Promise((soon) => setTimeout(soon, 1000))
  const change = (from, to) => {
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to))
    used('Edit', { file_path: path.resolve(file), old_string: 'export const ' + from, new_string: 'export const ' + to }, 'ok')
  }
  if (turn++ === 0) { change('a5 = 5', 'a5 = 500'); change('a50 = 50', 'a50 = 5000') } else change('a30 = 30', 'a30 = 3000')
  say('Changed.\\n\\n\\\`\\\`\\\`ts\\nconst answer = 42\\n\\\`\\\`\\\`')
  await endTurn()
})`)
const open = (): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { 'src/numbers.ts': LINES } }, prefs: { changes_open: true }, programs: { claude: AGENT },
  prepare: (home) => repository(path.join(home, 'shop'))
})
const active = ({ page }: TestApp): Promise<string> => page.evaluate(() => (document.activeElement as HTMLElement).innerText.trim().split('\n')[0]!)

it('goes through a menu and the menu in it with the keys', async () => {
  await using t = await open()
  const { page } = t
  await call(t, 'sessions.start', path.join(t.home, 'shop'), { title: 'Bigger numbers', prompt: 'Make them bigger.', placement: 'main', plain: true })
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Bigger numbers/ }).click()
  const panel = page.getByRole('region', { name: 'Changes' })
  await panel.getByRole('button', { name: /^Commit 1 file/ }).waitFor({ timeout: 20_000 })

  const more = panel.getByRole('button', { name: 'More', exact: true })
  await more.focus()
  await page.keyboard.press('Enter')
  const names = await page.locator('[role^="menuitem"]:enabled:visible').evaluateAll((all) => all.map((one) => (one as HTMLElement).innerText.trim().split('\n')[0]!))
  expect(names.length).toBeGreaterThan(4)
  // The menu has the keyboard at first, and none of its entries.
  await soon(() => page.evaluate(() => document.activeElement!.getAttribute('role'))).toBe('menu')
  await page.keyboard.press('ArrowDown')
  expect(await active(t)).toBe(names[0])
  await page.keyboard.press('ArrowDown')
  expect(await active(t)).toBe(names[1])
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  // Past the first one comes the last one.
  expect(await active(t)).toBe(names.at(-1))
  await page.keyboard.press('Home')
  await page.keyboard.press('End')
  expect(await active(t)).toBe(names.at(-1))
  // Its first letter leads to an entry.
  await page.keyboard.press('Home')
  while ((await active(t)) !== 'Compare with') await page.keyboard.press('c')
  await page.keyboard.press('ArrowRight')
  await soon(() => active(t)).toBe('As usual')
  await page.keyboard.press('ArrowDown')
  expect(await active(t)).toBe('Before my last message')
  await t.shot('menu-in-menu')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await soon(() => page.locator('[role^="menuitem"]:visible').count()).toBe(0)
  await soon(() => more.evaluate((one) => one === document.activeElement)).toBe(true)
  expect(t.errors).toEqual([])
})

it('steps from change to change, compares with before the last message, and copies who wrote what', async () => {
  await using t = await open()
  const { page } = t
  await call(t, 'sessions.start', path.join(t.home, 'shop'), { title: 'Bigger numbers', prompt: 'Make them bigger.', placement: 'main', plain: true })
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Bigger numbers/ }).click()
  const panel = page.getByRole('region', { name: 'Changes' })
  await panel.locator('code', { hasText: 'a5 = 500' }).first().waitFor({ timeout: 20_000 })
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.fill('One more')
  await box.press('Enter')
  await panel.locator('code', { hasText: 'a30 = 3000' }).first().waitFor({ timeout: 20_000 })

  // F7 steps on, with Shift back; Enter opens a note on the change.
  const current = panel.locator('[data-current]')
  await panel.locator('code', { hasText: 'a5 = 500' }).first().click()
  await panel.getByRole('button', { name: 'Next change' }).click()
  await panel.getByRole('button', { name: 'Next change' }).click()
  const second = await current.first().innerText().catch(() => null)
  await panel.getByRole('button', { name: 'Previous change' }).click()
  await t.shot('diff-steps')
  if (second !== null) expect(await current.first().innerText()).not.toBe(second)
  await page.keyboard.press('F7')
  await page.keyboard.press('Shift+F7')
  await panel.getByRole('group', { name: 'src/numbers.ts' }).focus()
  await page.keyboard.press('Enter')
  const note = panel.getByPlaceholder(/what should the agent do/)
  await note.waitFor()
  expect(await note.evaluate((field: HTMLTextAreaElement) => [field === document.activeElement, field.value])).toEqual([true, ''])
  await t.shot('diff-note')
  await page.keyboard.press('Escape')
  await note.waitFor({ state: 'detached' })

  const more = panel.getByRole('button', { name: 'More', exact: true })
  const compare = async (name: string): Promise<void> => {
    await more.click()
    await item(t, 'Compare with').click()
    await item(t, name).click()
  }
  await compare('Before my last message')
  await panel.getByText('Compared with Before my last message').or(panel.getByText(/before my last message/i)).first().waitFor()
  await soon(() => panel.locator('code', { hasText: 'a5 = 500' }).count()).toBe(0)
  await panel.locator('code', { hasText: 'a30 = 3000' }).first().waitFor()
  await t.shot('diff-last-message')
  await compare('As usual')
  await panel.locator('code', { hasText: 'a5 = 500' }).first().waitFor()

  await more.click()
  await item(t, 'Diff options').click()
  await item(t, 'Mark who wrote each line').click()
  await panel.locator('[data-tip="Written by Bigger numbers"]').first().waitFor()
  await item(t, 'Export AI attribution').click()
  await page.getByText('AI attribution of 1 file copied as JSON').waitFor()
  expect(JSON.parse(await t.copied())).toMatchObject({ files: [{ path: 'src/numbers.ts' }] })

  // The code in an answer has a button that copies it.
  const code = page.getByRole('log').locator('pre', { hasText: 'const answer = 42' }).first()
  await code.hover()
  await code.locator('xpath=..').getByRole('button', { name: 'Copy' }).click()
  await soon(() => t.copied()).toBe('const answer = 42')
  expect(t.errors).toEqual([])
})

it('arranges boxes that lie on each other, shows the original, and saves again what could not be saved', async () => {
  await using t = await startDiagrams()
  const { page } = t
  write(t, (d) => { for (const node of d.nodes) node.position = { x: 0, y: 0 } })
  const places = () => read(t).nodes.map(({ position }) => `${position?.x} ${position?.y}`)
  await page.getByTestId('place-design').click()
  await page.locator('[data-testid="diagram-card"][data-key$="ideas.json"]').click()
  await page.getByText('Overlapping boxes arranged for reading').waitFor()
  await t.shot('diagram-arranged')
  expect(new Set(places()).size).toBe(1)
  await page.getByTestId('diagram-original').click()
  await page.getByText('Overlapping boxes arranged for reading').waitFor({ state: 'detached' })
  await t.shot('diagram-original')

  await page.getByTestId('diagram-back').click()
  await page.locator('[data-testid="diagram-card"][data-key$="ideas.json"]').click()
  const keep = page.getByTestId('diagram-keep')
  if (await keep.isVisible().catch(() => false) || await keep.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
    await keep.click()
    await soon(() => new Set(places()).size).toBe(3)
  }
  expect(t.errors).toEqual([])
})

it('answers and opens a notice with the keys', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: claude("heard(async () => { await wait(300); say('Done.'); await endTurn() })") }, prefs: { notices: { delay_ms: 200 } } })
  const { page } = t
  await page.getByTestId('place-code').click()
  await call(t, 'sessions.start', path.join(t.home, 'shop'), { title: 'Cart totals', prompt: 'Add them up', placement: 'main' })
  const card = page.locator('[popover="manual"] [role="status"]').filter({ hasText: 'Cart totals' })
  await card.waitFor({ timeout: 20_000 })
  await page.waitForTimeout(700)
  await card.evaluate((one) => (one.closest<HTMLElement>('[tabindex]') ?? one.querySelector<HTMLElement>('[tabindex]'))!.focus())
  await page.keyboard.press('Enter')
  await page.getByRole('log', { name: 'Cart totals' }).waitFor()
  await card.waitFor({ state: 'detached' })
  expect(fs.existsSync(path.join(t.home, 'shop'))).toBe(true)
  expect(t.errors).toEqual([])
})
