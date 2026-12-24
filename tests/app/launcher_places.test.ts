import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { repository } from './repository'

/** Writes down where it runs, how it was started and what it was told. */
const AGENT = claude(`
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.com' })); process.exit() }
const told = (text) => fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'heard.txt'), JSON.stringify({ cwd: process.cwd(), args, text }) + '\\n')
// Cosmo asks it for its models too.
if (!args.includes('-p')) told(null)
heard(async (text) => {
  told(text)
  say('I have it.')
  await endTurn()
})`)
const PULL = { number: 7, title: 'Pay later', body: 'Lets people pay in 30 days.', state: 'OPEN', url: 'https://github.com/acme/shop/pull/7', headRefName: 'pay-later', baseRefName: 'main', isDraft: false, isCrossRepository: false, reviewDecision: '', mergeable: 'MERGEABLE', author: { login: 'grace' }, additions: 1, deletions: 0, changedFiles: 1, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', statusCheckRollup: [], reviews: [], comments: [] }
const GH = `
if (args[0] === 'pr') console.log(${JSON.stringify(JSON.stringify([PULL]))}.slice(...(args[1] === 'list' ? [0] : [1, -1])))
else console.log('[]')`
const git = (folder: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], { cwd: folder, encoding: 'utf8' })
const told = (t: TestApp): { cwd: string; args: string[]; text: string | null }[] => {
  const file = path.join(t.home, 'heard.txt')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as ReturnType<typeof told>[number]) : []
}
const open = async (t: TestApp) => {
  await t.page.getByTestId('new-task').click()
  const window = t.page.getByTestId('launcher')
  await window.getByRole('button', { name: /^Claude Code, [^.]*$/ }).waitFor()
  return window
}
const gone = (t: TestApp): Promise<void> => t.page.getByTestId('launcher').waitFor({ state: 'detached', timeout: 15_000 })

it('works on a pull request in a worktree of its branch, in one that is there, and in the folder itself', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n' } }, programs: { claude: AGENT, gh: GH }, prepare: (home) => {
      const [shop, origin] = [path.join(home, 'shop'), path.join(home, 'origin.git')]
      repository(shop)
      git(shop, 'switch', '-qc', 'pay-later')
      fs.writeFileSync(path.join(shop, 'later.ts'), 'export {}\n')
      git(shop, 'add', '.')
      git(shop, 'commit', '-qm', 'Pay later')
      git(home, 'clone', '-q', '--bare', shop, origin)
      git(shop, 'switch', '-q', 'main')
      git(shop, 'branch', '-qD', 'pay-later')
      git(shop, 'remote', 'add', 'origin', origin)
      git(shop, 'worktree', 'add', '-q', '-b', 'old-idea', path.join(home, 'old/old-idea'))
    }
  })
  const { page, home } = t
  let window = await open(t)
  await window.getByRole('button', { name: 'From an issue' }).click()
  await page.getByRole('menuitem', { name: /Pay later/ }).click()
  await window.getByRole('button', { name: /^Where it runs: / }).getByText('#7').waitFor()
  await t.shot('launcher-pull')
  await window.getByTestId('start').click()
  await gone(t)
  await expect.poll(() => told(t).at(-1)?.text, { timeout: 20_000 }).toContain('GitHub pull request #7: Pay later')
  const tree = told(t)[0]!.cwd
  expect(git(tree, 'branch', '--show-current').trim()).toBe('pay-later')
  expect(fs.existsSync(path.join(tree, 'later.ts'))).toBe(true)

  // The next one is not on that branch by itself.
  window = await open(t)
  await window.getByRole('button', { name: 'Where it runs: New worktree' }).click()
  await page.getByRole('menuitemradio', { name: /old-idea/ }).or(page.getByRole('menuitem', { name: /old-idea/ })).click()
  await window.getByTestId('brief').fill('Go on with the old idea')
  await page.keyboard.press(`${MOD}+Enter`)
  await gone(t)
  await expect.poll(() => told(t).filter(({ cwd }) => cwd === path.join(home, 'old/old-idea')).at(-1)?.text, { timeout: 20_000 }).toContain('Go on with the old idea')

  window = await open(t)
  await window.getByRole('button', { name: 'Where it runs: New worktree' }).click()
  await page.getByRole('menuitemradio', { name: /This folder/ }).or(page.getByRole('menuitem', { name: /This folder/ })).click()
  await window.getByTestId('brief').fill('Look around')
  // Twice is once.
  await page.keyboard.press(`${MOD}+Enter`)
  await page.keyboard.press(`${MOD}+Enter`)
  await gone(t)
  await expect.poll(() => told(t).filter(({ cwd, text }) => cwd === path.join(home, 'shop') && text !== null).length, { timeout: 20_000 }).toBe(1)
  expect(await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Look around/ }).count()).toBe(1)

  // The folder was chosen last.
  window = await open(t)
  await window.getByRole('button', { name: 'Where it runs: This folder' }).waitFor()
  expect(t.errors).toEqual([])
})

it('keeps what was written when a start fails', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT, gh: GH }, prepare: (home) => repository(path.join(home, 'shop')) })
  const { page, home } = t
  const window = await open(t)
  // The branch of the pull request is nowhere to be fetched from.
  await window.getByRole('button', { name: 'From an issue' }).click()
  await page.getByRole('menuitem', { name: /Pay later/ }).click()
  await window.getByRole('button', { name: /^Where it runs: / }).getByText('#7').waitFor()
  const brief = window.getByTestId('brief')
  const written = `${await brief.inputValue()}\n\nIn 30 days, not more.`
  await brief.fill(written)
  await window.getByTestId('start').click()
  await page.getByRole('alert').first().waitFor({ timeout: 15_000 })
  await t.shot('launcher-failed')
  expect(await brief.inputValue()).toBe(written)
  expect(told(t)).toEqual([])

  await window.getByRole('button', { name: /^Where it runs: / }).click()
  await page.getByRole('menuitemradio', { name: /This folder/ }).or(page.getByRole('menuitem', { name: /This folder/ })).click()
  await window.getByTestId('start').click()
  await gone(t)
  await expect.poll(() => told(t).find(({ text }) => text !== null), { timeout: 20_000 }).toMatchObject({ cwd: path.join(home, 'shop'), text: expect.stringContaining('In 30 days, not more.') as string })
})

it('works without git, and says what to do when there is no agent', async () => {
  await using t = await launch({ trusted: true, projects: { notes: { 'a.md': 'a\n' } } })
  const { page } = t
  await page.getByTestId('new-task').click()
  const window = page.getByTestId('launcher')
  await window.getByText('This folder').waitFor()
  await window.getByTestId('brief').fill('Sort my notes')
  await t.shot('launcher-no-agent')
  await t.shotOther('launcher-no-agent')
  expect(await window.getByTestId('start').isDisabled()).toBe(true)
  expect(await window.getByTestId('launch-base').count()).toBe(0)
  expect(t.errors).toEqual([])
})
