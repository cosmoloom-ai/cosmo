import path from 'node:path'
import { expect, test } from 'vitest'
import { FakeService } from '../core/integrations/server'
import { GH, hub, readHub } from './gh'
import { git, repository } from './git_tools'
import { launch, MOD, type TestApp } from './harness'

const view = async ({ page }: TestApp, name: string): Promise<void> => {
  await page.getByTestId('place-git').click()
  await page.getByRole('radiogroup', { name: 'Git' }).or(page.getByRole('group', { name: 'Git' })).or(page.getByRole('tablist', { name: 'Git' })).getByText(name, { exact: true }).click()
}
/** The repository is on a service, and nothing of it can leave this computer. */
const on = (remote: string) => (home: string): void => {
  const dir = path.join(home, 'shop')
  repository(dir)
  git(dir, 'remote', 'add', 'origin', remote)
  git(dir, 'config', 'core.sshCommand', 'false')
}

const ISSUE = {
  key: 'SHOP-7',
  fields: {
    summary: 'Cart is empty after signing in', status: { id: '3', name: 'In review', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' }, issuetype: { name: 'Bug' }, project: { key: 'SHOP', name: 'Shop' },
    labels: ['cart'], reporter: { displayName: 'Grace' }, description: 'Add a book, then sign in.', updated: '2026-12-20T10:00:00.000+0000', comment: { comments: [{ author: { displayName: 'Linus' }, body: 'Only with two books.', created: '2026-12-20T11:00:00.000+0000' }] }
  }
}

test('a repository on GitLab shows its merge requests, pipelines and issues, and starts work from them', async () => {
  const forge = await FakeService.start()
  const merge = { iid: 7, title: 'Pay with a gift card', state: 'opened', draft: true, author: { username: 'grace' }, source_branch: 'gift', target_branch: 'main', web_url: `${forge.url}/acme/shop/-/merge_requests/7`, updated_at: '2026-12-20T10:00:00Z', description: 'Adds **gift cards**.', head_pipeline: { id: 90 } }
  const issue = { iid: 3, title: 'Sell records', state: 'opened', author: { username: 'linus' }, labels: ['wish'], assignees: [{ id: 1, username: 'ada.l' }], web_url: `${forge.url}/acme/shop/-/issues/3`, updated_at: '2026-12-19T10:00:00Z', description: 'Long ones, too.' }
  forge.on('GET /api/v4/user', { username: 'ada.l' })
  forge.on('/merge_requests/7/notes', [{ author: { username: 'linus' }, body: 'Needs a test.', created_at: '2026-12-20T10:00:00Z', system: false }]).on('PUT /merge_requests/7', {}).on('/merge_requests/7', merge).on('/merge_requests?', [merge])
  forge.on('/pipelines/90/jobs', [{ id: 501, name: 'test', stage: 'check', status: 'failed', web_url: `${forge.url}/j/501` }, { id: 500, name: 'build', stage: 'check', status: 'success', web_url: `${forge.url}/j/500` }])
  forge.on('/pipelines/90/bridges', [{ id: 502, name: 'deploy', stage: 'ship', downstream_pipeline: { status: 'success', web_url: `${forge.url}/p/91` } }]).on('/jobs/501/trace', 'Expected 12, got 0')
  forge.on('/pipelines?', [{ id: 90, ref: 'gift', sha: '0123456789ab', source: 'push', status: 'failed', web_url: `${forge.url}/p/90`, updated_at: '2026-12-20T10:00:00Z' }])
  forge.on('/issues/3/notes', []).on('/issues/3', issue).on('/issues?', [issue])
  try {
    await using t = await launch({ trusted: true, projects: { shop: {} }, prepare: on(`${forge.url}/acme/shop.git`) })
    const { page } = t
    // Nobody knows yet what runs there, and nobody asked it.
    await view(t, 'Pull requests')
    await page.getByText('Cosmo does not know what runs on 127.0.0.1').waitFor()
    expect(forge.received).toEqual([])
    await t.shot('sources-unknown')
    await page.getByRole('button', { name: 'Open Integrations' }).click()
    await page.getByRole('button', { name: 'Sign in to GitLab' }).click()
    await page.getByTestId('sign-site').fill(forge.url)
    await page.getByTestId('sign-secret').fill('glpat-good')
    await page.keyboard.press('Enter')
    await page.getByText('Signed in to GitLab as ada.l').waitFor()
    await page.keyboard.press('Escape')

    // The same list and page as GitHub's, without what GitLab does not offer from here.
    await page.getByRole('option', { name: 'Pay with a gift card' }).click()
    await page.getByRole('heading', { name: 'Pay with a gift card' }).waitFor()
    await page.getByText('Needs a test.').waitFor()
    await t.shot('sources-merge-request')
    await t.shotOther('sources-merge-request')
    expect(await page.getByRole('button', { name: 'Approve' }).count()).toBe(0)
    expect(await page.getByText(/^Files \d/).count()).toBe(0)
    await page.getByRole('button', { name: 'Mark ready' }).click()
    await expect.poll(() => forge.received.filter(({ method }) => method === 'PUT').map(({ json }) => json as unknown)).toEqual([{ title: 'Pay with a gift card' }])
    await page.getByText('1 failed').click()
    await page.getByText('check · test').waitFor()

    await view(t, 'CI')
    await page.getByRole('option', { name: 'Pipeline #90' }).click()
    await page.getByText('child pipeline').waitFor()
    await page.getByRole('button', { name: 'Show the log' }).first().click()
    await page.getByText('Expected 12, got 0').waitFor()
    await t.shot('sources-pipeline')

    await view(t, 'Issues')
    await page.getByRole('option', { name: 'Sell records' }).click()
    await page.getByText('Long ones, too.').waitFor()
    await page.getByRole('button', { name: 'Start task' }).click()
    await expect.poll(() => page.getByTestId('brief').inputValue()).toContain('GitLab issue #3: Sell records')
    await t.shot('sources-launcher')
    expect(t.errors).toEqual([])
  } finally {
    forge.stop()
  }
})

test('issues can come from Jira: signed in where the list would be, changed, created, and made a worktree', async () => {
  const site = await FakeService.start()
  site.on('/myself', { displayName: 'Ada Lovelace', name: 'ada' })
  site.on('GET /transitions', { transitions: [{ id: '31', name: 'Done' }] }).on('GET /priority', [{ name: 'High' }, { name: 'Low' }]).on('issuetypes', { values: [{ name: 'Task' }, { name: 'Bug' }] })
  site.on('GET /project', [{ key: 'SHOP', name: 'Shop' }, { key: 'WEB', name: 'Website' }])
  site.on('POST /transitions', {}).on('PUT /assignee', {}).on('PUT /issue/SHOP-7', {}).on('POST /comment', {})
  site.on('GET /issue/SHOP-7', ISSUE).on('GET /issue/SHOP-8', { ...ISSUE, key: 'SHOP-8', fields: { ...ISSUE.fields, summary: 'Sell records' } }).on('POST /issue', { key: 'SHOP-8' })
  site.on('GET /search', { issues: [ISSUE, { ...ISSUE, key: 'SHOP-9', fields: { ...ISSUE.fields, summary: 'Wrap presents' } }], startAt: 0, total: 2 })
  try {
    await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { gh: GH }, prepare: (home) => (on('git@github.com:acme/shop.git')(home), hub(home)) })
    const { page } = t
    await view(t, 'Issues')
    await page.getByRole('option', { name: 'Sell records' }).waitFor()
    await page.getByRole('button', { name: 'Where the issues come from' }).click()
    await t.shot('sources-choose')
    await page.getByRole('menuitemradio', { name: /^Jira/ }).or(page.getByRole('menuitem', { name: /^Jira/ })).click()
    await page.getByText('Nobody is signed in to Jira').waitFor()
    await t.shot('sources-signed-out')
    await t.shotOther('sources-signed-out')
    await page.getByRole('button', { name: 'Sign in to Jira' }).click()
    await page.getByRole('radio', { name: 'Server or Data Center' }).click()
    await page.getByTestId('sign-site').fill(site.url)
    await page.getByTestId('sign-secret').fill('jira-secret')
    await page.keyboard.press('Enter')

    await page.getByRole('option', { name: 'Wrap presents' }).waitFor()
    await t.shot('sources-jira')
    await page.getByRole('option', { name: 'Cart is empty' }).click()
    await page.getByText('Only with two books.').waitFor()
    await t.shot('sources-jira-issue')
    await t.shotOther('sources-jira-issue')
    await page.getByRole('button', { name: 'Assign to me' }).click()
    await expect.poll(() => site.received.some(({ method, url }) => method === 'PUT' && url.endsWith('/assignee'))).toBe(true)
    await page.getByRole('button', { name: 'Status' }).click()
    await page.getByRole('menuitemradio', { name: 'Done' }).or(page.getByRole('menuitem', { name: 'Done' })).click()
    await expect.poll(() => site.received.filter(({ method, url }) => method === 'POST' && url.endsWith('/transitions')).map(({ json }) => json as unknown)).toEqual([{ transition: { id: '31' } }])

    // Enter asks Jira itself.
    const field = page.getByRole('textbox', { name: 'Search, key or JQL…' })
    await field.fill('project = SHOP')
    await field.press('Enter')
    await expect.poll(() => site.received.some(({ query }) => query.get('jql') === 'project = SHOP')).toBe(true)
    await field.fill('')

    await page.getByRole('button', { name: 'New issue' }).click()
    const dialog = page.getByRole('dialog', { name: 'New issue' })
    await dialog.getByRole('button', { name: 'Type' }).click()
    await page.getByRole('menuitemradio', { name: 'Bug' }).or(page.getByRole('menuitem', { name: 'Bug' })).click()
    await dialog.getByRole('textbox', { name: 'Title' }).fill('Sell records')
    await t.shot('sources-new-issue')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await page.getByText('Created SHOP-8.').waitFor()
    await page.getByRole('heading', { name: 'Sell records' }).waitFor()
    expect(site.received.find(({ method, url }) => method === 'POST' && url.endsWith('/issue'))!.json).toMatchObject({ fields: { project: { key: 'SHOP' }, issuetype: { name: 'Bug' }, summary: 'Sell records' } })

    // Its worktree is called after it, and keeps its address.
    await page.getByRole('button', { name: 'More' }).last().click()
    await page.getByRole('menuitem', { name: 'Create worktree' }).click()
    await expect.poll(() => page.getByTestId('tree-name').inputValue()).toBe('shop-8-sell-records')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await expect.poll(() => git(path.join(t.home, 'shop'), 'branch', '--list', 'shop-8*')).toContain('shop-8-sell-records')

    // The choice stays with the project.
    await page.keyboard.press('Escape')
    await page.keyboard.press(`${MOD}+R`).catch(() => {})
    await view(t, 'Changes')
    await view(t, 'Issues')
    await page.getByRole('option', { name: 'Wrap presents' }).waitFor()
    expect(t.errors).toEqual([])
  } finally {
    site.stop()
  }
})

test('a GitHub Projects board shows its cards, moves them and opens them', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { gh: GH }, prepare: (home) => (on('git@github.com:acme/shop.git')(home), hub(home)) })
  const { page } = t
  await view(t, 'Issues')
  await page.getByRole('button', { name: 'Where the issues come from' }).click()
  await page.getByRole('menuitemradio', { name: /^Projects/ }).or(page.getByRole('menuitem', { name: /^Projects/ })).click()
  const column = (name: string) => page.getByRole('region', { name, exact: true })
  await column('Todo').getByText('Cart is empty after signing in').waitFor()
  await column('No status').getByText('Think about Easter').waitFor()
  await t.shot('sources-board')
  await t.shotOther('sources-board')

  const from = (await column('Todo').getByText('Cart is empty after signing in').boundingBox())!
  const to = (await column('Done').boundingBox())!
  await page.mouse.move(from.x + 20, from.y + 8)
  await page.mouse.down()
  await page.mouse.move(to.x + 60, to.y + 90, { steps: 8 })
  await t.shot('sources-board-drag')
  await page.mouse.up()
  await column('Done').getByText('Cart is empty after signing in').waitFor()
  const statusOf = (id: string): unknown => (readHub(t.home).boards[0]!.items.nodes.find((card) => card.id === id)!.fieldValueByName as { optionId: string } | null)?.optionId
  await expect.poll(() => statusOf('C1')).toBe('o3')

  // By the keyboard: the menu of a card.
  await column('Doing').getByRole('article').focus()
  await column('Doing').getByRole('button', { name: 'More' }).press('Enter')
  await page.getByRole('menuitemradio', { name: 'Todo' }).or(page.getByRole('menuitem', { name: 'Todo' })).click()
  await column('Todo').getByText('Count what is in the cart').waitFor()
  await expect.poll(() => statusOf('C2')).toBe('o1')

  // An issue of the repository opens beside the board; one that cannot be moved goes back.
  await column('Done').getByText('Cart is empty after signing in').click()
  await page.getByRole('heading', { name: 'Cart is empty after signing in' }).waitFor()
  await t.shot('sources-board-issue')
  hub(t.home, { fixed: true })
  await column('Todo').getByText('Cart is empty').or(column('Todo').getByText('Print the price tags')).first().click({ button: 'right' })
  await page.getByRole('menuitemradio', { name: 'Done' }).or(page.getByRole('menuitem', { name: 'Done' })).click()
  await page.getByText('The board is read-only').waitFor()
  await column('Todo').getByText('Print the price tags').waitFor()
  expect(t.errors).toEqual([])
})

test('a project of several repositories shows the pull requests, runs and issues of each', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'api/a.ts': '1\n', 'web/b.ts': '2\n' } }, programs: { gh: GH },
    prepare(home) {
      hub(home)
      for (const [name, remote] of [['api', 'git@github.com:acme/api.git'], ['web', 'git@bitbucket.org:acme/web.git']] as const) {
        const dir = path.join(home, 'shop', name)
        repository(dir)
        git(dir, 'remote', 'add', 'origin', remote)
        git(dir, 'config', 'core.sshCommand', 'false')
      }
    }
  })
  const { page } = t
  await view(t, 'Pull requests')
  await page.getByRole('option', { name: 'Count what is in the cart' }).click()
  await page.getByRole('heading', { name: 'Count what is in the cart' }).waitFor()
  await t.shot('sources-several')
  await page.getByRole('button', { name: 'Repository' }).click()
  await page.getByRole('menuitemradio', { name: /^web/ }).or(page.getByRole('menuitem', { name: /^web/ })).click()
  await page.getByText('Nobody is signed in to Bitbucket').waitFor()
  await page.getByRole('button', { name: 'Sign in to Bitbucket' }).waitFor()
  await t.shot('sources-several-signed-out')
  // Only one of them has runs: there is nothing to choose.
  await view(t, 'CI')
  await page.getByRole('option', { name: 'Open the shop' }).waitFor()
  expect(await page.getByRole('button', { name: 'Repository' }).count()).toBe(0)
  await view(t, 'Issues')
  await page.getByRole('option', { name: 'Sell records' }).click()
  await page.getByRole('heading', { name: 'Sell records' }).waitFor()
  expect(t.errors).toEqual([])
})
