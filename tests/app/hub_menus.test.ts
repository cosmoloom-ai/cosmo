import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { asked, GH, hub, readHub } from './gh'
import { git, repository, write } from './git_tools'
import { launch, type TestApp } from './harness'
import { choose, item, outside, soon } from './menu_kit'

// What the pages of GitHub offer beside reading: each thing once, as a person reaches it.

const SITE = 'https://github.com/acme/shop'
const agent = claude(`heard(async (text) => {
  fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'told.txt'), text + '\\n---\\n')
  say('I look into it.')
  await endTurn()
})`)
const start = (change: Record<string, unknown> = {}, prepare: (shop: string) => void = () => {}): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = []\n' } }, programs: { gh: GH, claude: agent },
  prepare(home) {
    repository(path.join(home, 'shop'), { remote: true })
    prepare(path.join(home, 'shop'))
    hub(home, change)
  }
})
const view = async ({ page }: TestApp, name: string): Promise<void> => {
  await page.getByTestId('place-git').click()
  await page.getByRole('radiogroup', { name: 'Git' }).or(page.getByRole('group', { name: 'Git' })).or(page.getByRole('tablist', { name: 'Git' })).getByText(name, { exact: true }).click()
}
const more = async (t: TestApp, name: string | RegExp): Promise<void> => {
  await t.page.getByRole('button', { name: 'More' }).last().click()
  await item(t, name).click()
}
const launcher = ({ page }: TestApp) => page.getByTestId('launcher')
const calls = (home: string): string => fs.readFileSync(path.join(home, 'gh.log'), 'utf8')

it('changes an issue, closes it and opens it again', async () => {
  await using t = await start()
  const { page, home } = t
  const done = await outside(t)
  const issue = (): Record<string, unknown> => readHub(home).issues.find(({ number }) => number === 42)!
  await view(t, 'Issues')
  const list = page.getByRole('listbox', { name: 'Issues' })
  await page.getByRole('textbox', { name: 'Find an issue' }).fill('records')
  await soon(() => list.getByRole('option').count()).toBe(1)
  await page.keyboard.press('Escape')
  await soon(() => list.getByRole('option').count()).toBe(2)
  await list.getByText('Cart is empty after signing in').click()
  await page.getByText('I see it, too.').waitFor()

  await more(t, 'Edit')
  const form = page.getByRole('dialog')
  await form.getByRole('textbox', { name: 'Title' }).fill('Cart is empty after signing out')
  await form.getByRole('textbox', { name: 'Description' }).fill('Only on Mondays.')
  await t.shot('hub-edit-issue')
  await form.getByRole('button', { name: 'Save' }).click()
  await page.getByRole('heading', { name: 'Cart is empty after signing out' }).waitFor()
  expect(issue()).toMatchObject({ title: 'Cart is empty after signing out', body: 'Only on Mondays.' })
  await more(t, 'Copy link')
  await soon(() => t.copied()).toBe(`${SITE}/issues/42`)
  await more(t, 'Copy suggested branch name')
  await soon(() => t.copied()).toBe('cart-is-empty-after-signing-out')
  await more(t, 'Open in browser')
  await soon(done).toEqual([`link ${SITE}/issues/42`])
  await more(t, 'Create worktree')
  await soon(() => page.getByRole('dialog').getByRole('textbox').first().inputValue()).toBe('cart-is-empty-after-signing-out')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  await more(t, 'Close issue')
  await page.getByRole('dialog').getByRole('button', { name: 'Close issue' }).click()
  await soon(() => issue().state).toBe('CLOSED')
  await choose(t, 'Which ones', 'Closed')
  await list.getByText('Cart is empty after signing out').waitFor()
  await t.shot('hub-closed-issues')
  await more(t, 'Reopen')
  await soon(() => issue().state).toBe('OPEN')
  expect(t.errors).toEqual([])
})

it('answers a pull request in every way, and gives its checks and comments to an agent', async () => {
  await using t = await start({}, (shop) => {
    git(shop, 'branch', 'cart-total')
    git(shop, 'push', '-q', 'origin', 'cart-total')
  })
  const { page, home } = t
  const done = await outside(t)
  const pull = (number = 12): Record<string, unknown> => readHub(home).pulls.find((one) => one.number === number)!
  await view(t, 'Pull requests')
  const list = page.getByRole('listbox', { name: 'Pull requests' })
  await list.getByText('Count what is in the cart').click()
  await page.getByText('What if the price is missing?').waitFor()
  await page.getByRole('button', { name: 'React' }).first().click()
  await t.shot('hub-reactions')
  await item(t, '🚀').click()
  await page.getByText('Reaction added').waitFor()
  expect(calls(home)).toContain('content=rocket')
  await page.getByRole('textbox', { name: 'Leave a comment' }).fill('Name the total.')
  await page.getByRole('button', { name: 'Request changes' }).click()
  await soon(() => pull().reviewDecision).toBe('CHANGES_REQUESTED')
  await soon(() => page.getByRole('textbox', { name: 'Leave a comment' }).inputValue()).toBe('')
  await more(t, 'Copy link')
  await soon(() => t.copied()).toBe(`${SITE}/pull/12`)
  await more(t, 'Open in browser')
  await soon(done).toEqual([`link ${SITE}/pull/12`])
  // The layers of its stack lead to each other.
  await page.getByRole('button', { name: /13/ }).first().click()
  await page.getByRole('heading', { name: 'Pay with a gift card' }).waitFor()
  await list.getByText('Count what is in the cart').click()

  await more(t, 'Start task')
  await launcher(t).getByText(/Count what is in the cart/).first().waitFor()
  await t.shot('hub-task-from-pull')
  await page.keyboard.press('Escape')
  await launcher(t).waitFor({ state: 'detached' })
  await more(t, 'Make a worktree')
  await page.getByRole('dialog').getByText(/#12/).first().waitFor()
  // The first Escape takes the name away, the second one closes the window.
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'detached' })

  await more(t, 'Close PR')
  await page.getByRole('dialog').getByRole('button', { name: 'Close PR' }).click()
  await soon(() => pull().state).toBe('CLOSED')
  await more(t, 'Reopen')
  await soon(() => pull().state).toBe('OPEN')
  await list.getByText('Try a darker shop window').click()
  await page.getByRole('button', { name: 'Merge #14' }).click()
  await item(t, 'Mark ready for review').click()
  await soon(() => pull(14).isDraft).toBe(false)

  // The branch is here now: the agent gets the failed checks, and then what was said.
  const tree = path.join(home, 'shop-total')
  await list.getByText('Count what is in the cart').click()
  await page.getByRole('button', { name: 'More' }).last().click()
  await item(t, 'Make a worktree').waitFor()
  git(path.join(home, 'shop'), 'worktree', 'add', '-q', tree, 'cart-total')
  await item(t, 'Show its changes').waitFor()
  await page.keyboard.press('Escape')
  await more(t, 'Fix broken checks')
  await soon(() => fs.existsSync(path.join(home, 'told.txt')) && fs.readFileSync(path.join(home, 'told.txt'), 'utf8')).toContain('Expected 12, got 0')
  await more(t, 'Let an agent address the comments')
  await soon(() => fs.readFileSync(path.join(home, 'told.txt'), 'utf8')).toContain('What if the price is missing?')
  await more(t, 'Show its changes')
  await page.getByRole('listbox', { name: 'Folders of the project' }).getByRole('option', { name: /cart-total/, selected: true }).waitFor()
  expect(t.errors).toEqual([])
})

it('stops a run, starts it again, and has an agent look at what failed', async () => {
  const run = { databaseId: 5, displayTitle: 'Count what is in the cart', workflowName: 'CI', headBranch: 'main', event: 'push', url: `${SITE}/actions/runs/5`, createdAt: '2026-12-20T08:00:00Z', updatedAt: '2026-12-20T08:03:00Z', headSha: 'abc' }
  const jobs = [{ databaseId: 501, name: 'test', status: 'completed', conclusion: 'failure', startedAt: '2026-12-20T08:00:00Z', completedAt: '2026-12-20T08:03:05Z', steps: [{ name: 'Run the tests', status: 'completed', conclusion: 'failure' }] }]
  await using t = await start({ runs: [{ ...run, status: 'in_progress', conclusion: '', jobs }, { ...run, databaseId: 6, displayTitle: 'Break the workflow', status: 'completed', conclusion: 'failure', jobs: [] }] })
  const { page, home } = t
  const done = await outside(t)
  await view(t, 'CI')
  // A run can fail before any job begins.
  await page.getByRole('listbox', { name: 'CI' }).getByText('Break the workflow').click()
  await page.getByText('This run started no job').waitFor()
  await t.shot('ci-no-jobs')
  await page.getByRole('listbox', { name: 'CI' }).getByText('Count what is in the cart').click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await soon(() => readHub(home).runs[0]!.conclusion).toBe('cancelled')
  await more(t, 'Copy link')
  await soon(() => t.copied()).toBe(`${SITE}/actions/runs/5`)
  await more(t, 'Open in browser')
  await soon(done).toEqual([`link ${SITE}/actions/runs/5`])
  await more(t, 'Run again')
  await soon(() => readHub(home).runs[0]!.status).toBe('in_progress')
  hub(home, { runs: [{ ...run, status: 'completed', conclusion: 'failure', jobs }] })
  await page.getByRole('button', { name: 'Fix with agent' }).click({ timeout: 40_000 })
  await soon(() => fs.existsSync(path.join(home, 'told.txt')) && fs.readFileSync(path.join(home, 'told.txt'), 'utf8')).toContain('Expected 12, got 0')
  expect(asked(home)).toEqual(['run cancel 5', 'run rerun 5'])
  expect(t.errors).toEqual([])
}, 90_000)

it('has another board, and starts work from its cards', async () => {
  const field = { id: 'F1', name: 'Status', options: [{ id: 'o1', name: 'Todo', color: 'GRAY' }] }
  const card = (id: string, type: string, content: Record<string, unknown>) => ({ id, type, fieldValueByName: { optionId: 'o1' }, content })
  const board = (id: string, number: number, title: string, nodes: unknown[]) => ({ id, number, title, url: `https://github.com/orgs/acme/projects/${number}`, closed: false, owner: { login: 'acme' }, field, items: { pageInfo: { hasNextPage: false }, nodes } })
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = []\n' } }, programs: { gh: GH, claude: agent },
    prepare(home) {
      repository(path.join(home, 'shop'))
      git(path.join(home, 'shop'), 'remote', 'add', 'origin', 'git@github.com:acme/shop.git')
      git(path.join(home, 'shop'), 'config', 'core.sshCommand', 'false')
      hub(home, { boards: [
        board('P1', 1, 'Winter', [card('C1', 'ISSUE', { title: 'Cart is empty after signing in', number: 42, state: 'OPEN', url: `${SITE}/issues/42`, repository: { nameWithOwner: 'acme/shop' } })]),
        board('P2', 2, 'Summer', [card('C2', 'DRAFT_ISSUE', { title: 'Think about ice cream', body: '' }), card('C3', 'ISSUE', { title: 'Print the price tags', number: 3, state: 'OPEN', url: 'https://github.com/acme/tags/issues/3', repository: { nameWithOwner: 'acme/tags' } })])
      ] })
    }
  })
  const { page } = t
  const done = await outside(t)
  await view(t, 'Issues')
  await page.getByRole('button', { name: 'Where the issues come from' }).click()
  await item(t, /^Projects/).click()
  await page.getByText('Cart is empty after signing in').waitFor()
  await page.getByRole('article').first().focus()
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Cart is empty after signing in' }).waitFor()
  await choose(t, 'Project', 'Summer')
  await page.getByText('Think about ice cream').waitFor()
  await t.shot('hub-board')
  await page.getByText('Think about ice cream').click({ button: 'right' })
  await item(t, 'Start task').click()
  await launcher(t).getByText('Think about ice cream').first().waitFor()
  await page.keyboard.press('Escape')
  await launcher(t).waitFor({ state: 'detached' })
  await page.getByText('Print the price tags').click({ button: 'right' })
  await item(t, 'Copy link').click()
  await soon(() => t.copied()).toBe('https://github.com/acme/tags/issues/3')
  await page.getByText('Print the price tags').click({ button: 'right' })
  await item(t, 'Open in browser').click()
  await soon(done).toEqual(['link https://github.com/acme/tags/issues/3'])
  await page.getByRole('textbox', { name: 'Find a card' }).fill('cream')
  await soon(() => page.getByRole('group', { name: 'Projects' }).getByRole('article').count()).toBe(1)
  expect(t.errors).toEqual([])
})

it('says where a pull request starts when there is none, and lets an agent write its words', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/cart.ts': 'export const cart = []\n' } },
    programs: { gh: GH, claude: claude(`
      if (args.includes('-p')) process.stdout.write('{"base": "main", "title": "Sell gift cards", "body": "They pay for a cart.", "draft": false}')
      else heard(async () => { say('ok'); await endTurn() })`) },
    prepare(home) {
      const shop = path.join(home, 'shop')
      repository(shop, { remote: true })
      git(shop, 'switch', '-qc', 'gifts')
      write(shop, { 'src/gift.ts': 'export const gift = 1\n' })
      git(shop, 'add', '-A')
      git(shop, 'commit', '-qm', 'gift')
      hub(home, { pulls: [], issues: [], runs: [] })
    }
  })
  const { page, home } = t
  await view(t, 'Issues')
  await page.getByText('No open issues').waitFor()
  await page.getByRole('button', { name: 'Show closed ones' }).click()
  await page.getByText('Nothing closed yet').waitFor()
  await view(t, 'Pull requests')
  await page.getByText('No open pull requests').waitFor()
  await t.shot('hub-no-pulls')
  await page.getByRole('button', { name: 'Show closed ones' }).click()
  await page.getByText('Nothing closed yet').waitFor()
  await choose(t, 'Which ones', 'Open')
  await page.getByRole('button', { name: 'Show changes' }).click()
  await page.getByRole('button', { name: 'Open pull request' }).or(page.getByRole('button', { name: 'Publish branch' })).first().click()
  if (await page.getByRole('dialog').count() === 0) await page.getByRole('button', { name: 'Open pull request' }).click()
  const form = page.getByRole('dialog', { name: 'Open pull request' })
  await form.getByRole('button', { name: 'Let an agent write it' }).click()
  await soon(() => form.getByRole('textbox', { name: 'Title' }).inputValue()).toBe('Sell gift cards')
  await t.shot('hub-written')
  await form.getByRole('switch', { name: 'Draft' }).click()
  await form.getByRole('button', { name: 'Open draft' }).click()
  await soon(() => readHub(home).pulls[0]).toMatchObject({ title: 'Sell gift cards', isDraft: true, baseRefName: 'main', headRefName: 'gifts' })
  expect(t.errors).toEqual([])
})
