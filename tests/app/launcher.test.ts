import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { repository } from './repository'
import { CODEX } from './stand_ins'

/** Answers its first message and says what it got. */
const AGENT = claude(`
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.com' })); process.exit() }
heard(async (text) => {
  fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'heard.txt'), process.cwd() + '\\n' + text + '\\n---\\n')
  say('I have it.')
  await endTurn()
})`)
const GH = `
const issues = [{ number: 42, title: 'Cart is empty after signing in', body: 'Steps: add a book, sign in.', state: 'OPEN', url: 'https://github.com/acme/shop/issues/42', labels: [], author: { login: 'ada' }, updatedAt: '2026-12-01T10:00:00Z', createdAt: '2026-12-01T10:00:00Z', comments: [] }]
if (args[0] === 'issue') console.log(JSON.stringify(args[1] === 'list' ? issues : issues[0]))
else if (args[0] === 'pr' && args[1] === 'view') { console.error('no pull requests found'); process.exit(1) }
else if (args[0] === 'pr') console.log('[]')
else if (args[0] === 'run') console.log('[]')`

const open = (t: TestApp, more: Record<string, string> = {}): Promise<void> => t.page.getByTestId('new-task').click(more)
const heard = (t: TestApp): string => (fs.existsSync(path.join(t.home, 'heard.txt')) ? fs.readFileSync(path.join(t.home, 'heard.txt'), 'utf8') : '')
const PLAN = JSON.stringify([{ id: 't1', title: 'Save a cart', detail: 'Keep it for 30 days.', status: 'todo', requirements: [] }, { id: 't2', title: 'Gift cards', detail: '', status: 'todo', requirements: [] }])

it('starts a task in a worktree of its own, with what was written and chosen', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n', 'src/checkout.ts': 'export {}\n' } }, programs: { claude: AGENT, codex: CODEX, gh: GH }, prepare: (home) => repository(path.join(home, 'shop'), 'release')
  })
  const { page } = t
  await page.getByRole('heading', { name: 'All quiet' }).waitFor()
  await page.keyboard.press(`${MOD}+n`)
  const window = page.getByTestId('launcher')
  await window.getByRole('button', { name: /^Claude Code, [^.]*$/ }).waitFor()
  await t.shot('launcher-empty')
  expect(await window.getByTestId('start').isDisabled()).toBe(true)

  // `@` finds files; Enter takes one and starts nothing.
  await page.keyboard.type('Save the cart in @cart')
  await page.getByRole('listbox', { name: 'Files' }).getByRole('option').first().waitFor()
  await t.shot('launcher-files')
  await t.shotOther('launcher-files')
  await page.keyboard.press('Enter')
  expect(await window.getByTestId('brief').inputValue()).toContain('@src/cart.ts')

  // What was written stays when the window is closed.
  await page.keyboard.press('Escape')
  await window.waitFor({ state: 'detached' })
  await open(t)
  expect(await window.getByTestId('brief').inputValue()).toContain('Save the cart in @src/cart.ts')

  await window.getByTestId('launch-base').click()
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Branches and commits')
  await page.getByRole('option', { name: /release/ }).waitFor()
  await t.shot('launcher-branch')
  // At once, before the list follows: nothing of the old one is taken.
  await page.keyboard.type('rel')
  await page.keyboard.press('Enter')
  await window.getByText('from release').waitFor()
  await page.keyboard.press(`${MOD}+Enter`)
  await window.waitFor({ state: 'detached' })
  await page.getByRole('heading', { name: /Save the cart/ }).waitFor()
  await expect.poll(() => heard(t), { timeout: 20_000 }).toContain('Save the cart in @src/cart.ts')
  expect(heard(t).split('\n')[0]).not.toBe(path.join(t.home, 'shop'))
  await open(t)
  expect(await window.getByTestId('brief').inputValue()).toBe('')

  // An `@` that finds nothing says so, and Escape puts that away before the window.
  await page.keyboard.type('Ask @nothinglikethis')
  const none = window.getByText('No matching files or folders')
  await none.waitFor()
  // Under the text, where the files would be.
  expect((await none.boundingBox())!.y).toBeGreaterThan((await window.getByTestId('brief').boundingBox())!.y)
  await t.shot('launcher-no-files')
  await t.shotOther('launcher-no-files')
  await page.keyboard.press('Escape')
  await window.getByText('No matching files or folders').waitFor({ state: 'detached' })

  // With Shift it starts, and the window stays for the next one.
  await window.getByTestId('brief').fill('Write the release notes')
  await page.keyboard.press(`${MOD}+Shift+Enter`)
  await expect.poll(() => heard(t), { timeout: 20_000 }).toContain('Write the release notes')
  await expect.poll(() => window.getByTestId('brief').inputValue()).toBe('')
  await page.getByText('Write the release notes', { exact: false }).first().waitFor()
  await t.shot('launcher-next')
  await page.keyboard.type('Then the change log')
  await page.keyboard.press(`${MOD}+Enter`)
  await window.waitFor({ state: 'detached' })
  await page.getByRole('heading', { name: 'Then the change log' }).waitFor({ timeout: 20_000 })
  expect(t.errors).toEqual([])
})

it('lets several agents work side by side, and takes the brief from an issue or the plan', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { '.cosmo/tasks.json': PLAN } }, programs: { claude: AGENT, codex: CODEX, gh: GH }, prepare: (home) => {
      repository(path.join(home, 'shop'))
      fs.mkdirSync(path.join(home, '.codex'))
      fs.writeFileSync(path.join(home, '.codex/auth.json'), '{}')
    }
  })
  const { page } = t
  await open(t)
  const window = page.getByTestId('launcher')
  await window.getByRole('button', { name: 'From an issue' }).click()
  await page.getByRole('menuitem', { name: /Cart is empty/ }).waitFor()
  await t.shot('launcher-issues')
  await t.shotOther('launcher-issues')
  await page.getByRole('menuitem', { name: /Cart is empty/ }).click()
  await expect.poll(() => window.getByTestId('brief').inputValue()).toContain('Steps: add a book')
  await window.getByRole('button', { name: /^Codex/ }).hover()
  await window.getByRole('button', { name: 'Let Codex work on it too' }).click()
  await window.getByText('2 agents work on it side by side').waitFor()
  await t.shot('launcher-two')
  await t.shotOther('launcher-two')
  await window.getByRole('button', { name: /Take it away/ }).click()
  expect(await window.getByTestId('brief').inputValue()).toBe('')
  await window.getByRole('button', { name: 'From the plan' }).click()
  await page.getByRole('menuitem', { name: 'Save a cart' }).click()
  expect(await window.getByTestId('brief').inputValue()).toBe('Save a cart\n\nKeep it for 30 days.')
  await window.getByTestId('start').click()
  await window.waitFor({ state: 'detached' })
  await expect.poll(() => page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Save a cart/ }).count()).toBe(2)
  const tasks = JSON.parse(fs.readFileSync(path.join(t.home, 'shop/.cosmo/tasks.json'), 'utf8')) as { id: string; status: string }[]
  expect(tasks.find(({ id }) => id === 't1')?.status).toBe('doing')
  const checkouts = (): number => execFileSync('git', ['worktree', 'list'], { cwd: path.join(t.home, 'shop'), encoding: 'utf8' }).trim().split('\n').length
  await expect.poll(checkouts, { timeout: 15_000 }).toBe(3)

  // It opens as it was left: both agents.
  await open(t)
  await window.getByText('2 agents work on it side by side').waitFor()
  expect(t.errors).toEqual([])
})

it('has an agent plan it first, as a mission, only where that can work', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n' }, notes: { 'a.md': 'a\n' } }, programs: { claude: AGENT, gh: GH }, prepare: (home) => repository(path.join(home, 'shop'), 'release') })
  const { page } = t
  await open(t)
  const window = page.getByTestId('launcher')
  const plan = window.getByTestId('plan-first')
  await plan.waitFor()
  expect(await plan.isDisabled()).toBe(true)
  await page.keyboard.type('Sell gift cards in the shop')
  await t.shot('launcher-plan')
  await t.shotOther('launcher-plan')
  await window.getByRole('button', { name: 'Plain session' }).click()
  await plan.waitFor({ state: 'detached' })
  await window.getByRole('button', { name: 'Plain session' }).click()
  await plan.click()
  await window.waitFor({ state: 'detached' })
  const missions = (): { goal: string; state: string; seat: { agent: string } }[] => {
    const folder = path.join(t.home, 'shop/.cosmo/missions')
    return fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) as ReturnType<typeof missions>[number]) : []
  }
  await expect.poll(missions).toMatchObject([{ goal: 'Sell gift cards in the shop', state: 'plan', seat: { agent: 'claude_code' } }])
  await expect.poll(() => heard(t), { timeout: 20_000 }).toContain('Sell gift cards in the shop')

  // The palette finds it among the work, and opens it as what it is.
  await page.getByRole('button', { name: 'Home' }).click()
  const title = page.getByRole('heading', { name: /Sell gift cards/ })
  await title.waitFor({ state: 'detached' })
  await page.keyboard.press(`${MOD}+k`)
  await page.getByTestId('palette-search').fill('@gift cards')
  await page.getByRole('option', { name: /Sell gift cards/ }).first().waitFor()
  await t.shot('palette-mission')
  await page.keyboard.press('Enter')
  await page.getByTestId('palette-search').waitFor({ state: 'detached' })
  await title.waitFor()

  // Its brief is gone; another is written for the next.
  await open(t)
  expect(await window.getByTestId('brief').inputValue()).toBe('')
  expect(t.errors).toEqual([])
})

it('changes the agent, its model and what it may do in the window of a card', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT, codex: CODEX } })
  const { page } = t
  await open(t)
  const window = page.getByTestId('launcher')
  const card = (name: string) => window.locator(`[data-card][aria-label^="${name}, "]`)
  await card('Codex').click()
  await expect.poll(() => card('Codex').getAttribute('aria-pressed')).toBe('true')
  expect(await card('Claude Code').getAttribute('aria-pressed')).toBe('false')

  // The window lies in the card, whose text lets a click through to it: the window itself must not.
  await window.getByTestId('launch-model').click()
  const picker = page.getByRole('dialog').filter({ has: page.getByRole('radiogroup', { name: 'Agent' }) }).last()
  await t.shot('launcher-picker')
  await picker.getByRole('radio', { name: 'Plans only' }).click()
  await window.locator('footer').getByText('Plans only', { exact: true }).waitFor()
  await picker.getByRole('radio', { name: 'Claude Code' }).click()
  await expect.poll(() => card('Claude Code').getAttribute('aria-pressed')).toBe('true')
  expect(t.errors).toEqual([])
})
