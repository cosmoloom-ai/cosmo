import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { asked, GH, hub, readHub } from './gh'
import { git, repository, write } from './git_tools'
import { launch, type TestApp } from './harness'

const view = async ({ page }: TestApp, name: string): Promise<void> => {
  await page.getByTestId('place-git').click()
  await page.getByRole('radiogroup', { name: 'Git' }).or(page.getByRole('group', { name: 'Git' })).or(page.getByRole('tablist', { name: 'Git' })).getByText(name, { exact: true }).click()
}
const size = ({ app }: TestApp, width: number, height: number): Promise<void> => app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0]!.setContentSize(width!, height!), [width, height])
/** As a person does: a message ignores clicks right after it came. */
const undo = async ({ page }: TestApp): Promise<void> => {
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).last().click()
}

const FILES = { 'src/cart.ts': 'export const cart = []\n', 'src/price.ts': 'export const price = 1\n', 'docs/old.md': '# Old\n\nSome words that stay.\n' }
/** main with a merged branch, a branch that is ahead, a tag and a worktree with changes. */
function shop(home: string): void {
  const dir = path.join(home, 'shop')
  repository(dir, { remote: true })
  git(dir, 'switch', '-qc', 'gifts')
  write(dir, { 'src/gift.ts': 'export const gift = 1\n' })
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'Sell gift cards')
  git(dir, 'switch', '-q', 'main')
  write(dir, { 'src/cart.ts': 'export const cart = []\nexport const total = () => cart.length\n' })
  git(dir, 'commit', '-qam', 'Count the cart')
  git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge the gift cards', 'gifts')
  git(dir, 'tag', 'v1')
  git(dir, 'switch', '-qc', 'records')
  git(dir, 'mv', 'docs/old.md', 'docs/notes.md')
  write(dir, { 'src/record.ts': 'export const record = 33\n' })
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'Sell records', '-m', 'Long ones and short ones.')
  git(dir, 'switch', '-q', 'main')
  git(dir, 'worktree', 'add', '-q', path.join(home, 'shop-darker'), '-b', 'darker')
  write(path.join(home, 'shop-darker'), { 'src/price.ts': 'export const price = 2\n' })
  write(dir, { 'src/price.ts': 'export const price = 3\n' })
}

it('shows what happened in the repository and works with its commits and branches', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, prepare: shop })
  const { page, home } = t
  const dir = path.join(home, 'shop')
  await view(t, 'History')
  const list = page.getByRole('listbox', { name: 'History' })
  await list.getByText('Merge the gift cards').waitFor()
  await t.shot('git-history')
  await t.shotOther('git-history')

  // A commit says what it is and what it changed; the arrow keys go through the list.
  await list.getByText('Sell records').click()
  await page.getByText('Long ones and short ones.').waitFor()
  await page.getByRole('listbox', { name: 'Files' }).getByRole('option', { name: 'src/record.ts' }).click()
  await page.getByText('export const record = 33').waitFor()
  await t.shot('git-commit')
  await t.shotOther('git-commit')
  await list.focus()
  await page.keyboard.press('ArrowDown')
  await page.getByRole('heading', { name: 'Merge the gift cards' }).waitFor()

  // Onto the branch that is checked out, then back to where it was.
  const head = git(dir, 'rev-parse', 'HEAD')
  await list.getByText('Sell records').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Cherry-pick onto main' }).click()
  await expect.poll(() => git(dir, 'log', '-1', '--format=%s')).toBe('Sell records')
  await list.getByText('Merge the gift cards').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move main here' }).hover()
  await page.getByRole('menuitem', { name: 'Keep the changes', exact: true }).click()
  await expect.poll(() => git(dir, 'rev-parse', 'HEAD')).toBe(head)
  expect(fs.readFileSync(path.join(dir, 'src/record.ts'), 'utf8')).toContain('33')
  await undo(t)
  await expect.poll(() => git(dir, 'log', '-1', '--format=%s')).toBe('Sell records')

  // Branches: compared, made, deleted and brought back.
  const branches = page.getByRole('listbox', { name: 'Branches' })
  await branches.getByRole('option', { name: 'gifts' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Compare with main' }).click()
  await page.getByRole('heading', { name: 'gifts compared with main' }).waitFor()
  await branches.getByRole('option', { name: 'records' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('button', { name: 'Delete anyway' }).click()
  await expect.poll(() => git(dir, 'branch', '--list', 'records')).toBe('')
  await undo(t)
  await expect.poll(() => git(dir, 'branch', '--list', 'records')).toContain('records')
  await page.getByRole('button', { name: 'New branch' }).click()
  await page.getByRole('textbox', { name: 'Name of the branch' }).fill('bad name')
  await page.getByRole('button', { name: 'Create branch' }).click()
  await page.getByRole('dialog').getByText(/name/i).first().waitFor()
  await page.getByRole('textbox', { name: 'Name of the branch' }).fill('stickers')
  await page.keyboard.press('Enter')
  await expect.poll(() => git(dir, 'branch', '--show-current')).toBe('stickers')

  // A small window shows the branches in the place of the commits.
  await page.keyboard.press('Escape')
  await size(t, 1000, 680)
  if (await page.getByRole('button', { name: 'Back to the list' }).isVisible()) await page.getByRole('button', { name: 'Back to the list' }).click()
  await page.getByRole('button', { name: 'Branches' }).click()
  await t.shot('git-branches-small')
  await branches.getByRole('option', { name: 'gifts' }).click()
  await list.getByText('Sell gift cards').waitFor()
  await expect.poll(() => list.getByText('Count the cart').count()).toBe(0)
  expect(t.errors).toEqual([])
})

it('shows what is changed in every folder of the project, and what was put away', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, prepare: shop })
  const { page, home } = t
  const dir = path.join(home, 'shop')
  await view(t, 'Changes')
  const folders = page.getByRole('listbox', { name: 'Folders of the project' })
  await folders.getByRole('option', { name: /Main folder/ }).waitFor()
  await page.getByText('export const price = 3').waitFor()
  await folders.getByRole('option', { name: /darker/ }).click()
  await page.getByText('export const price = 2').waitFor()
  await t.shot('git-changes')
  await t.shotOther('git-changes')

  await folders.getByRole('option', { name: /Main folder/ }).click()
  await page.getByText('export const price = 3').waitFor()
  await page.getByRole('button', { name: 'More' }).last().click()
  await page.getByRole('menuitem', { name: 'Put changes away' }).click()
  await expect.poll(() => git(dir, 'stash', 'list')).not.toBe('')
  await expect.poll(() => fs.readFileSync(path.join(dir, 'src/price.ts'), 'utf8')).toContain('= 1')
  await page.getByText('Put away', { exact: true }).waitFor()
  // The rows that were there before fade.
  await expect.poll(() => page.getByText('price.ts', { exact: true }).count()).toBe(1)
  // Nothing is changed there any more, so nothing is said to be.
  await expect.poll(() => folders.getByRole('option', { name: /Main folder/ }).innerText()).not.toContain('+1')
  await t.shot('git-stash')
  await page.getByRole('button', { name: 'Take back', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => fs.readFileSync(path.join(dir, 'src/price.ts'), 'utf8')).toContain('= 3')
  await expect.poll(() => git(dir, 'stash', 'list')).toBe('')

  // A small window has no room for the list: the folders and what was put away are in menus.
  await page.getByRole('button', { name: 'More' }).last().click()
  await page.getByRole('menuitem', { name: 'Put changes away' }).click()
  await expect.poll(() => git(dir, 'stash', 'list')).not.toBe('')
  await size(t, 1000, 680)
  await page.getByRole('button', { name: '1', exact: true }).click()
  await page.getByRole('menuitem').first().hover()
  await page.getByRole('menuitem', { name: 'Take back', exact: true }).click()
  await expect.poll(() => git(dir, 'stash', 'list')).toBe('')
  expect(t.errors).toEqual([])
})

it('reads, answers, reviews and merges pull requests', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, programs: { gh: GH }, prepare: (home) => (shop(home), hub(home)) })
  const { page, home } = t
  const pull = (): Record<string, unknown> => readHub(home).pulls.find(({ number }) => number === 12)!
  await view(t, 'Pull requests')
  const list = page.getByRole('listbox', { name: 'Pull requests' })
  await list.getByText('Count what is in the cart').waitFor()
  await t.shot('git-pulls')
  await list.getByText('Count what is in the cart').click()
  await page.getByText('What if the price is missing?').waitFor()
  await t.shot('git-pull')
  await t.shotOther('git-pull')

  await page.getByRole('button', { name: 'Reply' }).first().click()
  await page.getByRole('textbox', { name: 'Reply in this thread' }).fill('Then it counts as nothing.')
  await page.keyboard.press('Enter')
  await page.getByText('Then it counts as nothing.').waitFor()
  await page.getByRole('button', { name: 'Resolve', exact: true }).click()
  await expect.poll(() => (pull().threads as { isResolved: boolean }[])[0]!.isResolved).toBe(true)

  await page.getByText('Files 3').click()
  const files = page.getByRole('listbox', { name: 'Files' })
  await files.getByRole('option', { name: 'src/cart.ts' }).click()
  await page.getByText('export const empty').waitFor()
  const viewed = page.getByRole('status').filter({ hasText: 'of 3 viewed' })
  const before = Number((await viewed.textContent())!.split(' ')[0])
  await t.shot('git-pull-files')
  await files.focus()
  await page.keyboard.press('Space')
  await expect.poll(() => (pull().files as { viewerViewedState: string }[])[1]!.viewerViewedState).toBe('VIEWED')
  await page.getByText(`${before + 1} of 3 viewed`).waitFor()

  await page.getByText('1 failed').click()
  await page.getByRole('button', { name: /test/ }).first().click()
  await page.getByText('Expected 12, got 0').waitFor()
  await t.shot('git-pull-checks')
  // Its branch is not here: a worktree is offered.
  await page.getByRole('button', { name: 'Fix with agent' }).click()
  await page.getByText('cart-total is not on this computer yet').waitFor()

  await page.getByText('Conversation', { exact: true }).click()
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect.poll(() => pull().reviewDecision).toBe('APPROVED')
  await page.getByRole('button', { name: /^Merge #12/ }).or(page.getByRole('button', { name: /^Merge/ })).first().click()
  await page.getByRole('menuitem', { name: 'Squash and merge' }).last().click()
  await expect.poll(() => pull().state).toBe('MERGED')
  expect(asked(home).filter((line) => line.startsWith('pr merge'))).toEqual(['pr merge 12 --squash'])
  expect(t.errors).toEqual([])
})

it('reads issues, starts tasks from them, and follows the runs', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, programs: { gh: GH }, prepare: (home) => (shop(home), hub(home, { budget: { core: { limit: 5000, remaining: 320, reset: Date.now() / 1000 + 720 }, graphql: { limit: 5000, remaining: 4000, reset: 0 } } })) })
  const { page, home } = t
  await view(t, 'Issues')
  await page.getByText(/^320 GitHub requests left$/).waitFor()
  const list = page.getByRole('listbox', { name: 'Issues' })
  await list.getByText('Cart is empty after signing in').waitFor()
  await t.shot('git-issues')
  await list.getByText('Cart is empty after signing in').click()
  await page.getByText('I see it, too.').waitFor()
  await t.shot('git-issue')
  await page.getByRole('textbox', { name: 'Leave a comment' }).fill('Found it.')
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await page.getByText('Found it.').waitFor()
  await page.getByRole('button', { name: 'Start task' }).click()
  await page.getByTestId('launcher').getByText(/Cart is empty after signing in/).first().waitFor()
  await page.keyboard.press('Escape')

  await view(t, 'CI')
  await page.getByRole('listbox', { name: 'CI' }).getByText('Count what is in the cart').click()
  await page.getByText('Run the tests').waitFor()
  await page.getByRole('button', { name: 'Show the log' }).click()
  await page.getByText('Expected 12, got 0').waitFor()
  await t.shot('git-ci')
  await t.shotOther('git-ci')
  await page.getByRole('button', { name: 'More' }).last().click()
  await page.getByRole('menuitem', { name: 'Run the failed jobs again' }).click()
  await expect.poll(() => readHub(home).runs[0]!.status).toBe('in_progress')
  expect(asked(home)).toEqual(['issue comment 42 --body-file -', 'run rerun 5 --failed'])
  expect(t.errors).toEqual([])
})

it('runs no git in a folder the user does not trust', async () => {
  // The repository would run a program with every look at its state.
  const trap = path.join(os.tmpdir(), `cosmo-trap-${process.pid}`)
  await using t = await launch({
    projects: { shop: FILES }, programs: { gh: GH }, prepare: (home) => (shop(home), hub(home), git(path.join(home, 'shop'), 'config', 'core.fsmonitor', `touch '${trap}'; false`))
  })
  fs.rmSync(trap, { force: true })
  const { page } = t
  const later = page.getByRole('button', { name: /not now|don.t trust|restricted/i }).first()
  if (await later.isVisible().catch(() => false)) await later.click()
  for (const name of ['Changes', 'History', 'Pull requests', 'CI']) {
    await view(t, name)
    await page.getByRole('button', { name: 'Trust workspace…' }).waitFor()
  }
  await t.shot('git-not-trusted')
  expect(fs.existsSync(trap)).toBe(false)
  expect(fs.existsSync(path.join(t.home, 'gh.log'))).toBe(false)
  expect(t.errors).toEqual([])
})

it('says what is missing where nothing can be shown', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, prepare: shop })
  await view(t, 'Pull requests')
  await t.page.getByText('Install the GitHub CLI (gh) to see pull requests, issues and CI.').waitFor()
  await t.shot('git-no-gh')
  await view(t, 'CI')
  await t.page.getByRole('button', { name: 'Try again' }).waitFor()
  expect(t.errors).toEqual([])
})

it('works with a project of several repositories, each on its own', async () => {
  await using t = await launch({
    trusted: true, projects: { suite: { 'web/page.ts': 'export const page = 1\n', 'api/route.ts': 'export const route = 1\n' } }, programs: { gh: GH },
    prepare: (home) => {
      hub(home)
      for (const name of ['web', 'api']) repository(path.join(home, 'suite', name))
      write(path.join(home, 'suite/web'), { 'page.ts': 'export const page = 2\n' })
      write(path.join(home, 'suite/api'), { 'route.ts': 'export const route = 2\n', 'more.ts': 'export const more = 1\n' })
      git(path.join(home, 'suite/web'), 'switch', '-qc', 'cart-total')
    }
  })
  const { page, home } = t
  page.setDefaultTimeout(8000)
  await view(t, 'Changes')
  const files = page.getByRole('listbox', { name: 'Changes' })
  await files.getByRole('option', { name: 'more.ts' }).waitFor()
  await page.getByRole('button', { name: 'Repository' }).click()
  await page.getByRole('menuitemcheckbox', { name: /web/ }).or(page.getByRole('menuitemradio', { name: /web/ })).or(page.getByRole('menuitem', { name: /web/ })).click()
  await files.getByRole('option', { name: 'page.ts' }).waitFor()
  await page.getByRole('textbox', { name: 'Commit message' }).fill('A second page')
  await t.shot('git-several')
  await page.getByRole('button', { name: 'Commit 1 file' }).click()
  await expect.poll(() => git(path.join(home, 'suite/web'), 'log', '-1', '--format=%s')).toBe('A second page')
  expect(git(path.join(home, 'suite/api'), 'log', '-1', '--format=%s')).toBe('Start the shop')
  // One message for all of them, and all of them back.
  write(path.join(home, 'suite/web'), { 'page.ts': 'export const page = 3\n' })
  await page.getByRole('button', { name: 'Repository' }).click()
  await page.getByRole('menuitemradio', { name: 'All repos…' }).click()
  const all = page.getByRole('dialog', { name: 'All repos' })
  await all.getByRole('textbox', { name: 'Commit message' }).fill('Third page and route')
  await all.getByRole('checkbox', { name: 'web' }).click()
  await all.getByRole('button', { name: 'Commit in 1 repo' }).waitFor()
  await all.getByRole('checkbox', { name: 'web' }).click()
  // Its branch has a pull request.
  await all.getByRole('button', { name: '#12, Checks failing' }).waitFor()
  await t.shot('git-all-repositories')
  await t.shotOther('git-all-repositories')
  await all.getByRole('button', { name: 'Commit in 2 repos' }).click()
  await page.getByText('Committed in 2 repos').waitFor()
  const last = (): string[] => ['web', 'api'].map((name) => git(path.join(home, 'suite', name), 'log', '-1', '--format=%s'))
  expect(last()).toEqual(['Third page and route', 'Third page and route'])
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(last).toEqual(['A second page', 'Start the shop'])
  // Neither has a remote: both say so, and nothing else happened.
  await all.getByRole('button', { name: 'Push 2 repos' }).click()
  await expect.poll(() => all.getByRole('alert').count()).toBe(2)
  await t.shot('git-all-repositories-failed')
  // With the keys alone.
  await all.getByRole('textbox', { name: 'Commit message' }).fill('Once more')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(last).toEqual(['Once more', 'Once more'])
  await page.keyboard.press('Escape')
  await all.waitFor({ state: 'detached' })
  await view(t, 'History')
  await page.getByRole('button', { name: 'Repository' }).waitFor()
  await page.getByRole('listbox', { name: 'History' }).getByRole('option').first().waitFor()
  expect(t.errors).toEqual([])
})
