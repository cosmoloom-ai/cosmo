import path from 'node:path'
import { expect, it } from 'vitest'
import { FakeService } from '../core/integrations/server'
import { repository } from './git_tools'
import { launch } from './harness'
import { soon, until } from './menu_kit'

// Issues from Linear, in the window: signed in where the list would be, narrowed to a team, changed, answered and created.

const STATES = [{ id: 's1', name: 'Todo', type: 'unstarted', position: 1 }, { id: 's2', name: 'In progress', type: 'started', position: 2 }, { id: 's3', name: 'Done', type: 'completed', position: 3 }]
const TEAMS = [{ id: 't1', key: 'SHOP', name: 'Shop' }, { id: 't2', key: 'WEB', name: 'Website' }]
const issue = (n: number, team: (typeof TEAMS)[number], title: string) => ({
  id: `${team.id}-${n}`, identifier: `${team.key}-${n}`, title, url: `https://linear.app/acme/issue/${team.key}-${n}`, branchName: `ada/${team.key.toLowerCase()}-${n}`, priority: 2,
  updatedAt: '2026-12-20T10:00:00.000Z', state: STATES[0], team, project: null, assignee: null, creator: { displayName: 'grace' }, labels: { nodes: [{ name: 'cart' }] }
})

/** Linear, as far as Cosmo asks it. */
async function linear() {
  const service = await FakeService.start()
  const all = [issue(1, TEAMS[0]!, 'Cart is empty'), ...Array.from({ length: 59 }, (_, i) => issue(i + 2, TEAMS[0]!, `Shelf ${i + 2}`)), issue(1, TEAMS[1]!, 'Slow front page')]
  const refuse = { create: true }
  const answer = (body: unknown) => (_req: unknown, res: import('node:http').ServerResponse) => void res.end(JSON.stringify(body))
  service.reply('POST /graphql', (req, res) => {
    const { query, variables = {} } = req.json as { query: string; variables?: Record<string, any> }
    const say = (data: unknown): void => answer({ data })(req, res)
    if (query.includes('commentCreate') || query.includes('issueUpdate')) return say({ commentCreate: { success: true }, issueUpdate: { success: true } })
    if (query.includes('issueCreate')) {
      if (refuse.create) return answer({ errors: [{ message: 'Title is not allowed here' }] })(req, res)
      all.unshift(issue(99, TEAMS[1]!, variables.input.title))
      return say({ issueCreate: { success: true, issue: { identifier: 'WEB-99', url: 'https://linear.app/acme/issue/WEB-99' } } })
    }
    if (query.includes('searchIssues')) return say({ searchIssues: { nodes: all.filter(({ title }) => title.includes(variables.term)) } })
    if (query.includes('CosmoTeams')) return say({ teams: { nodes: TEAMS } })
    if (query.includes('CosmoTeam(')) return say({ team: { states: { nodes: STATES }, members: { nodes: [{ id: 'u1', displayName: 'ada' }] } } })
    if (query.includes('CosmoIssue(')) {
      const one = all.find(({ id, identifier }) => id === variables.id || identifier === variables.id)
      return say({ issue: one && { ...one, description: 'Add a book, then **sign in**.', comments: { nodes: [{ body: 'Only with two books.', createdAt: '2026-12-20T11:00:00Z', user: { displayName: 'linus' } }] }, team: { ...one.team, states: { nodes: STATES }, members: { nodes: [{ id: 'u1', displayName: 'ada' }] } } } })
    }
    if (query.includes('CosmoViewer')) return say({ viewer: { id: 'u1', displayName: 'ada' } })
    const team = variables.filter?.team?.id?.eq as string | undefined
    const fits = all.filter((one) => !team || one.team.id === team)
    const from = Number(variables.after ?? 0)
    const nodes = fits.slice(from, from + variables.first)
    const page = { nodes, pageInfo: { hasNextPage: from + nodes.length < fits.length, endCursor: String(from + nodes.length) } }
    return say({ issues: page, viewer: { assignedIssues: page, createdIssues: page } })
  })
  return { service, refuse, asked: (what: string) => service.received.filter(({ body }) => body.includes(what)).map(({ json }) => (json as { variables: Record<string, any> }).variables) }
}

it('shows issues of Linear, narrows them to a team, changes one and creates another', async () => {
  const { service, refuse, asked } = await linear()
  try {
    await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a' } }, prepare: (home) => repository(path.join(home, 'shop')) })
    const { page } = t
    // What would go to Linear goes to the stand-in.
    await t.app.evaluate((_electron, url) => {
      const real = globalThis.fetch
      globalThis.fetch = (to, init) => (String(to).startsWith('https://api.linear.app') ? real(`${url}/graphql`, init) : real(to, init))
    }, service.url)
    await page.getByTestId('place-git').click()
    await page.getByRole('main').getByText('Issues', { exact: true }).first().click()
    await t.shot('linear-no-service')
    await page.getByRole('button', { name: 'Where the issues come from' }).click()
    await page.getByRole('menuitemradio', { name: /^Linear/ }).click()
    await page.getByRole('button', { name: 'Sign in to Linear' }).click()
    await page.getByTestId('sign-secret').fill('lin_api_good')
    await page.keyboard.press('Enter')

    const rows = page.getByRole('listbox', { name: 'Issues' })
    await rows.getByRole('option', { name: 'Cart is empty' }).waitFor()
    await t.shot('linear-list')
    // The rest on request.
    await page.getByRole('button', { name: 'Load more' }).click()
    await until(() => expect(asked('CosmoIssues').at(-1)!.after).toBe('50'))
    await page.getByRole('button', { name: 'Load more' }).waitFor({ state: 'detached' })

    // One team only, and it stays so.
    await page.getByRole('button', { name: 'Team' }).click()
    await page.getByRole('menuitemradio', { name: /Website/ }).click()
    await rows.getByRole('option', { name: 'Slow front page' }).waitFor()
    await soon(() => rows.getByRole('option').count()).toBe(1)
    await page.getByRole('main').getByText('Changes', { exact: true }).first().click()
    await page.getByRole('main').getByText('Issues', { exact: true }).first().click()
    await rows.getByRole('option', { name: 'Slow front page' }).waitFor()
    await soon(() => rows.getByRole('option').count()).toBe(1)
    await t.shot('linear-team')

    // Changed and answered.
    await rows.getByRole('option', { name: 'Slow front page' }).click()
    await page.getByText('Only with two books.').waitFor()
    await page.getByRole('button', { name: 'Assignee' }).click()
    await page.getByRole('menuitemradio', { name: 'ada' }).click()
    await until(() => expect(asked('issueUpdate')).toEqual([{ id: 't2-1', input: { assigneeId: 'u1' } }]))
    await page.getByRole('button', { name: 'Status' }).click()
    await page.getByRole('menuitemradio', { name: 'In progress' }).click()
    await until(() => expect(asked('issueUpdate')[1]).toEqual({ id: 't2-1', input: { stateId: 's2' } }))
    await page.getByRole('button', { name: 'Priority' }).click()
    await page.getByRole('menuitemradio', { name: 'Urgent' }).click()
    await until(() => expect(asked('issueUpdate')[2]).toEqual({ id: 't2-1', input: { priority: 1 } }))
    await page.getByRole('textbox', { name: 'Leave a comment' }).fill('I look at it.')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await until(() => expect(asked('commentCreate')).toEqual([{ input: { issueId: 't2-1', body: 'I look at it.' } }]))
    await t.shot('linear-issue')

    // A new one: what the service refuses is said there, and nothing written is lost.
    await page.getByRole('button', { name: 'New issue' }).click()
    const dialog = page.getByRole('dialog', { name: /New issue/ })
    await dialog.getByRole('button', { name: 'Team' }).getByText('Website').waitFor()
    await dialog.getByRole('textbox', { name: 'Title' }).fill('Sell records')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await dialog.getByText('Title is not allowed here').waitFor()
    await t.shot('linear-refused')
    expect(await dialog.getByRole('textbox', { name: 'Title' }).inputValue()).toBe('Sell records')
    refuse.create = false
    await dialog.getByRole('button', { name: 'Create' }).click()
    await page.getByText('Created WEB-99').waitFor()
    await page.getByRole('heading', { name: 'Sell records' }).waitFor()
    expect(asked('issueCreate').at(-1)!.input).toMatchObject({ teamId: 't2', title: 'Sell records' })
    expect(t.errors).toEqual([])
  } finally {
    service.stop()
  }
})
