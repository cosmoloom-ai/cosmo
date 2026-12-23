import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import '../util/sandbox'
import { fromAdf, toAdf } from '../../../src/core/integrations/adf'
import { Connection, Group, Issue, IssueDetail, ME } from '../../../src/core/integrations'
import * as jira from '../../../src/core/integrations/jira'
import * as linear from '../../../src/core/integrations/linear'
import { FakeService } from './server'

let service: FakeService
beforeEach(async () => void (service = await FakeService.start()))
afterEach(() => service.stop())

const failure = (work: Promise<unknown>): Promise<any> => work.then(() => null, (e) => e)

const LINEAR_ISSUE = {
  id: '9cfb',
  identifier: 'ENG-123',
  title: 'Fix login redirect',
  url: 'https://linear.app/acme/issue/ENG-123',
  branchName: 'ann/eng-123-fix-login-redirect',
  priority: 2,
  updatedAt: '2026-12-01T10:00:00.000Z',
  state: { id: 's2', name: 'In Progress', type: 'started' },
  team: { id: 't1', key: 'ENG', name: 'Engineering' },
  project: null,
  assignee: { id: 'u1', displayName: 'ann' },
  labels: { nodes: [{ name: 'Bug' }] }
}
const PLAIN = { id: '77aa', identifier: 'ENG-9', title: 'Docs', url: 'u', branchName: '', priority: 0, updatedAt: '', state: null, team: null, assignee: null, labels: { nodes: [] } }

describe('Linear', () => {
  const issues = (teams: string[] = []) => linear.open({ conn: { ...Connection.default('linear'), teams }, secret: ' lin_api_x ' }, service.url).issues!

  it('lists the issues of a filter with the next page', async () => {
    service.on('assignedIssues', { data: { viewer: { assignedIssues: { nodes: [LINEAR_ISSUE, PLAIN], pageInfo: { hasNextPage: true, endCursor: 'cur-2' } } } } })
    service.on('issues(', { data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: 'x' } } } })
    const page = await issues().list('assigned', { group: 't1' })
    expect(page.next).toBe('cur-2')
    expect(page.issues[0]).toMatchObject({
      identifier: 'ENG-123',
      state: { id: 's2', name: 'In Progress', phase: 'started' },
      priority: { id: '2', name: 'High' },
      assignee: { id: 'u1', name: 'ann' },
      labels: ['Bug'],
      group: { key: 'ENG' }
    })
    expect(page.issues[1]).toMatchObject({ priority: null, assignee: null, group: null })
    // Linear's own branch name wins; a blank one is made from the issue.
    expect(page.issues.map(Issue.branchName)).toEqual(['ann/eng-123-fix-login-redirect', 'eng-9-docs'])
    expect(Issue.workspaceName(page.issues[0]!)).toBe('eng-123-fix-login-redirect')
    const [sent] = service.received
    expect(sent!.headers.authorization).toBe('lin_api_x')
    expect(sent!.json.variables).toEqual({ first: 50, after: null, filter: { state: { type: { nin: ['completed', 'canceled'] } }, team: { id: { eq: 't1' } } } })

    expect(await issues(['t1', 't2']).list('completed', { after: 'c' })).toEqual({ issues: [], next: null })
    expect(service.received[1]!.json.variables).toMatchObject({ after: 'c', filter: { state: { type: { in: ['completed', 'canceled'] } }, team: { id: { in: ['t1', 't2'] } } } })
  })

  it('gives an issue with what it can be set to', async () => {
    const detail = {
      ...LINEAR_ISSUE,
      description: 'After sign-in the app lands on /404.',
      team: {
        ...LINEAR_ISSUE.team,
        states: { nodes: [{ id: 's3', name: 'Done', type: 'completed', position: 3 }, { id: 's1', name: 'Todo', type: 'unstarted', position: 1 }, { id: 's2', name: 'In Progress', type: 'started', position: 2 }] },
        members: { nodes: [{ id: 'u1', displayName: 'ann' }, { id: 'u2', displayName: 'bo' }] }
      },
      comments: { nodes: [{ body: 'Second', createdAt: '2026-12-02', user: { displayName: 'bo' } }, { body: 'First', createdAt: '2026-12-01', user: { displayName: 'ann' } }] }
    }
    service.on('CosmoIssue', { data: { issue: detail } })
    const d = await issues().get('ENG-123')
    expect(d.states.map((s) => s.name)).toEqual(['Todo', 'In Progress', 'Done'])
    expect(d.notes.map((n) => n.body)).toEqual(['First', 'Second'])
    expect(d.assignees).toHaveLength(2)
    expect(d.priorities[0]).toEqual({ id: '1', name: 'Urgent' })
    expect(IssueDetail.taskPrompt(d, 'Linear')).toBe(
      'Work on Linear issue ENG-123: Fix login redirect\nhttps://linear.app/acme/issue/ENG-123\n\nAfter sign-in the app lands on /404.\n\nComments:\n- ann: First\n- bo: Second\n'
    )
  })

  it('writes only what changes', async () => {
    service.on('issueUpdate', { data: { issueUpdate: { success: true } } }).on('commentCreate', { data: { commentCreate: { success: false } } })
    service.on('issueCreate', { data: { issueCreate: { success: true, issue: { identifier: 'ENG-7', url: 'u7' } } } }).on('viewer', { data: { viewer: { id: 'me' } } })
    const api = issues()
    await api.update!('9cfb', { state: 's3', assignee: null, priority: '1' })
    expect(service.received[0]!.json.variables).toEqual({ id: '9cfb', input: { stateId: 's3', assigneeId: null, priority: 1 } })
    await api.update!('9cfb', { assignee: ME })
    expect(service.received[2]!.json.variables.input).toEqual({ assigneeId: 'me' })
    expect(await api.create!({ group: 't1', title: 'New', body: ' ' })).toEqual({ identifier: 'ENG-7', url: 'u7' })
    expect(service.received[3]!.json.variables.input).toEqual({ teamId: 't1', title: 'New' })
    expect((await failure(api.comment('9cfb', 'On it'))).message).toContain('commentCreate')
  })

  it('says when the token is refused', async () => {
    service.on('viewer', { errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] }, 400)
    expect(await failure(linear.verify({ conn: Connection.default('linear'), secret: 'bad' }, service.url))).toMatchObject({ kind: 'unauthorized', detail: 'Authentication required' })
  })

  it('reads identifiers and priorities people type', () => {
    expect(linear.parseIdentifier('eng-12')).toBe('ENG-12')
    expect(linear.parseIdentifier('https://linear.app/acme/issue/ENG-7/slug')).toBe('ENG-7')
    expect(linear.parseIdentifier('utf-x')).toBeNull()
    expect(['High', 'none', '4', 'normal', 'x'].map(linear.parsePriority)).toEqual(['2', '0', '4', '3', null])
    const teams = [{ id: 't1', key: 'ENG', name: 'Engineering' }]
    expect(Group.find(teams, ' eng ')).toBe(teams[0])
    expect(Group.find(teams, 'ops')).toBeNull()
  })
})

const JIRA_ISSUE = {
  key: 'SHOP-12',
  fields: {
    summary: 'Checkout fails on Safari',
    status: { id: '3', name: 'In Progress', statusCategory: { key: 'indeterminate' } },
    priority: { name: 'High' },
    assignee: { accountId: '5b10', displayName: 'Ann Lee' },
    reporter: { displayName: 'Bo' },
    issuetype: { name: 'Bug' },
    project: { key: 'SHOP', name: 'Shop' },
    updated: '2026-12-01T10:00:00.000+0000',
    labels: ['web', 'checkout']
  }
}

describe('Jira', () => {
  const conn = (over: Partial<Connection> = {}): Connection => ({ ...Connection.default('jira'), url: service.url, email: 'me@acme.io', auth: 'basic', ...over })
  const issues = (over: Partial<Connection> = {}) => jira.open({ conn: conn(over), secret: 'tok' }).issues!
  const jql = (n = -1): string => service.received.at(n)!.query.get('jql')!

  it('lists on Cloud, page by page', async () => {
    service.on('/rest/api/3/search/jql', { issues: [JIRA_ISSUE], nextPageToken: 'n2' })
    const page = await issues().list('assigned')
    expect(page.next).toBe('n2')
    expect(page.issues[0]).toMatchObject({
      identifier: 'SHOP-12',
      url: `${service.url}/browse/SHOP-12`,
      state: { name: 'In Progress', phase: 'started' },
      priority: { name: 'High' },
      assignee: { id: '5b10', name: 'Ann Lee' },
      type: 'Bug',
      group: { id: 'SHOP', key: 'SHOP', name: 'Shop' }
    })
    expect(jql()).toBe('assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC')
    expect(service.received[0]!.headers.authorization).toBe(`Basic ${Buffer.from('me@acme.io:tok').toString('base64')}`)
    await issues().list('done', { after: 'n2' })
    expect(service.received[1]!.url).toContain('nextPageToken=n2')
  })

  it('bounds the list of everything to the projects there are', async () => {
    service.on('/project/search', { values: [{ key: 'SHOP', name: 'Shop' }, { key: 'OPS', name: 'Ops' }] }).on('/search/jql', { issues: [] })
    await issues().list('all')
    expect(service.received[0]!.url).toContain('orderBy=-lastIssueUpdatedTime')
    expect(jql()).toBe('project in ("SHOP", "OPS") AND statusCategory != Done ORDER BY updated DESC')
  })

  it('uses version 2 and a bearer token on a server, and its older words', async () => {
    service.on('statusCategory', { errorMessages: ["Field 'statusCategory' does not exist"] }, 400)
    service.on('/rest/api/2/search', { startAt: 0, total: 3, issues: [JIRA_ISSUE] })
    const page = await issues({ server: true, email: '' }).list('all')
    expect(page.next).toBe('1')
    expect(jql()).toBe('resolution = Unresolved ORDER BY updated DESC')
    expect(service.received[0]!.headers.authorization).toBe('Bearer tok')
  })

  it('searches by query, key or words', async () => {
    service.on('jql=key = "SHOP-12"', { issues: [] }).on('jql=project = NOPE', { errorMessages: ["The value 'NOPE' does not exist"] }, 400)
    service.on('jql=text ~', { issues: [JIRA_ISSUE] }).on('jql=', { issues: [] })
    const api = issues()
    const cases: [string, string[], string | null][] = [
      ['shop-12', ['key = "SHOP-12"', 'text ~ "shop 12*"'], null],
      ['Login: fails!', ['text ~ "login fails*"'], null],
      ['c#', ['text ~ "c#"'], null],
      ['project = NOPE', ['project = NOPE', 'text ~ "project = nope*"'], "The value 'NOPE' does not exist"],
      ['assignee in (currentUser())', ['assignee in (currentUser())'], null],
      ['labels is EMPTY', ['labels is EMPTY'], null],
      ['status was Done', ['status was Done'], null],
      ['order by updated', ['order by updated'], null],
      ['checkout in safari', ['text ~ "checkout in safari*"'], null],
      ['()', [], null]
    ]
    for (const [text, queries, note] of cases) {
      const before = service.received.length
      const found = await api.search!(text)
      expect(service.received.slice(before).map((_, i) => jql(before + i)), text).toEqual(queries)
      expect(found.note, text).toBe(note)
    }
  })

  it('gives an issue with its next steps, and says what could not be read', async () => {
    const description = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Steps' }] }] }
    const comments = [{ author: { displayName: 'Ann Lee' }, created: 't', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { text: '@Bo' } }, { type: 'text', text: ' can you check?' }] }] } }]
    service.on('/transitions', { transitions: [{ id: '21', name: 'Start progress', to: { name: 'In Progress' } }, { id: '31', name: 'Done', to: { name: 'Done' } }] })
    service.on('/priority', { message: 'no' }, 403)
    service.on('/issue/SHOP-12', { ...JIRA_ISSUE, fields: { ...JIRA_ISSUE.fields, description, comment: { comments } } })
    const d = await issues().get('SHOP-12')
    expect(d).toMatchObject({ body: 'Steps', notes: [{ author: 'Ann Lee', body: '@Bo can you check?', created: 't' }], priorities: [] })
    expect(d.states).toEqual([{ id: '21', name: 'Start progress → In Progress' }, { id: '31', name: 'Done' }])
    expect(d.warning).toContain('no')
    expect(Issue.workspaceName(d.issue)).toBe('shop-12-checkout-fails-on-safari')
  })

  it('writes', async () => {
    service.on('POST /transitions', '', 204).on('POST /comment', {}, 201).on('PUT /assignee', '', 204).on('PUT /issue', '', 204).on('/myself', { accountId: '5b10', name: 'ann' })
    service.on('POST /issue', { key: 'SHOP-13' }, 201)
    const api = issues()
    await api.update!('SHOP-12', { state: '31', assignee: ME, priority: 'Low' })
    expect(service.received.filter((r) => r.method !== 'GET').map((r) => r.json)).toEqual([{ accountId: '5b10' }, { fields: { priority: { name: 'Low' } } }, { transition: { id: '31' } }])
    await api.comment('SHOP-12', 'Looking')
    expect(service.received.at(-1)!.json.body.type).toBe('doc')
    await issues({ server: true }).comment('SHOP-12', 'Looking')
    expect(service.received.at(-1)!.json).toEqual({ body: 'Looking' })
    expect(await api.create!({ group: 'SHOP', title: 'New', body: 'Text' })).toEqual({ identifier: 'SHOP-13', url: `${service.url}/browse/SHOP-13` })
    expect(service.received.at(-1)!.json.fields).toMatchObject({ project: { key: 'SHOP' }, issuetype: { name: 'Task' }, summary: 'New' })
  })

  it('finds the gateway for a scoped token, without showing the token to find it', async () => {
    service.on('/_edge/tenant_info', { cloudId: 'abc-123' }).on('/ex/jira/abc-123/rest/api/3/myself', { accountId: '5b10', displayName: 'Ann Lee' }).on('/rest/api/3/myself', {}, 401)
    // A pasted board address becomes the site.
    const verified = await jira.verify({ conn: conn({ url: `${service.url}/jira/boards/7` }), secret: 'scoped' }, service.url)
    expect(verified).toEqual({ url: service.url, api_base: `${service.url}/ex/jira/abc-123`, account: 'Ann Lee' })
    expect(service.received.map((r) => [r.url, !!r.headers.authorization])).toEqual([['/rest/api/3/myself', true], ['/_edge/tenant_info', false], ['/ex/jira/abc-123/rest/api/3/myself', true]])
  })
})

describe('Jira rich text', () => {
  const p = (...content: unknown[]) => ({ type: 'paragraph', content })
  const text = (t: string, href?: string) => ({ type: 'text', text: t, ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}) })
  const item = (...content: unknown[]) => ({ type: 'listItem', content })

  it('reads as text', () => {
    const cases: [unknown[], string][] = [
      [[p(text('Steps:')), { type: 'orderedList', content: [item(p(text('Open '), { type: 'inlineCard', attrs: { url: 'https://shop.test' } })), item(p(text('Pay')))] }], 'Steps:\n\n1. Open https://shop.test\n2. Pay'],
      [[{ type: 'bulletList', content: [item(p(text('a')), { type: 'bulletList', content: [item(p(text('b')))] })] }], '- a\n  - b'],
      [[{ type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'DONE' }, content: [text('x')] }, { type: 'taskItem', attrs: { state: 'TODO' }, content: [text('y')] }] }], '- [x] x\n- [ ] y'],
      [[{ type: 'codeBlock', attrs: { language: 'js' }, content: [text('x()')] }], '```js\nx()\n```'],
      [[{ type: 'heading', attrs: { level: 2 }, content: [text('Why')] }, { type: 'rule' }], '## Why\n\n---'],
      [[{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p(text('A'))] }, { type: 'tableHeader', content: [p(text('B'))] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [p(text('1'))] }, { type: 'tableCell', content: [p(text('2'))] }] }] }], '| A | B |\n| 1 | 2 |'],
      [[p(text('docs', 'https://d.test'), text(' '), text('https://e.test', 'https://e.test'))], '[docs](https://d.test) https://e.test'],
      [[p({ type: 'date', attrs: { timestamp: '1764547200000' } }), { type: 'mediaSingle', content: [] }], '2025-12-01\n\n[attachment]']
    ]
    for (const [content, expected] of cases) expect(fromAdf({ type: 'doc', content })).toBe(expected)
  })

  it('is made of paragraphs', () => {
    expect(toAdf('a\nb\n\nc')).toEqual({ type: 'doc', version: 1, content: [p(text('a'), { type: 'hardBreak' }, text('b')), p(text('c'))] })
  })
})
