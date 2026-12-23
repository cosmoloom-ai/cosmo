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
const CREW = JSON.stringify([{
  id: 'c1', name: 'Night shift', leader: { role: 'lead', agent: 'claude_code', model: 'default', effort: 'default', permission: 'inherit', instructions: '' },
  members: [{ role: 'reviewer', agent: 'claude_code', model: 'default', effort: 'default', permission: 'plan', instructions: 'Review it.' }], workplace: 'shared'
}])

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
  expect(await window.getByTestId('plan-first').count()).toBe(0)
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

it('starts a crew by its leader, a plain session without a brief, and keeps what was written when a start fails', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { '.cosmo/teams.json': CREW } }, programs: { claude: AGENT, gh: GH }, prepare: (home) => repository(path.join(home, 'shop')) })
  const { page, home } = t
  let window = await open(t)
  await window.getByRole('button', { name: /^Night shift, / }).click()
  await window.getByTestId('brief').fill('Sell gift cards')
  await t.shot('launcher-crew')
  await t.shotOther('launcher-crew')
  expect(await window.getByRole('button', { name: 'Plain session' }).count()).toBe(0)

  // The crew goes while the window is open: nothing starts, and nothing written is lost.
  fs.writeFileSync(path.join(home, 'shop/.cosmo/teams.json'), '[]')
  await window.getByTestId('start').click()
  const failure = page.getByText('This crew is no longer there')
  await failure.or(window.getByRole('button', { name: /^Claude Code/, pressed: true })).first().waitFor()
  await t.shot('launcher-failed')
  expect(await window.getByTestId('brief').inputValue()).toBe('Sell gift cards')
  expect(told(t)).toEqual([])
  fs.writeFileSync(path.join(home, 'shop/.cosmo/teams.json'), CREW)
  await window.getByRole('button', { name: /^Night shift, / }).click()
  await window.getByTestId('start').click()
  await gone(t)
  await expect.poll(() => told(t).at(-1)?.text, { timeout: 20_000 }).toContain('Sell gift cards')
  const runs = fs.readdirSync(path.join(home, 'shop/.cosmo/runs')).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(fs.readFileSync(path.join(home, 'shop/.cosmo/runs', name), 'utf8')) as { spec?: { crew_id: string | null } }).flatMap(({ spec }) => spec ?? [])
  expect(runs).toMatchObject([{ crew_id: 'c1' }])

  // It opens with the crew again; an agent in its place, at its prompt.
  window = await open(t)
  expect(await window.getByRole('button', { name: /^Night shift, / }).getAttribute('aria-pressed')).toBe('true')
  await window.getByRole('button', { name: /^Claude Code, / }).click()
  await window.getByRole('button', { name: 'Plain session' }).click()
  await t.shot('launcher-plain')
  const before = told(t).length
  await window.getByTestId('start').click()
  await gone(t)
  await expect.poll(() => told(t).length, { timeout: 20_000 }).toBe(before + 1)
  expect(told(t).at(-1)!.text).toBeNull()
  expect(t.errors).toEqual([])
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
  expect(await window.getByTestId('plan-first').count()).toBe(0)
  expect(t.errors).toEqual([])
})
