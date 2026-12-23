import { listAt, numAt, strAt, at } from '../gh/shape'
import * as workItems from '../work_items'
import type { Credential } from './connections'
import { IntegrationError } from './errors'
import { parseJson, request } from './http'
import { ME, type Choice, type Group, type Issue, type IssueChange, type IssueDetail, type IssuePage, type Issues, type NewIssue, type Phase, type Service } from './service'

const API = 'https://api.linear.app/graphql'
const PAGE = 50

const ISSUE = `id identifier title url branchName priority updatedAt
  state { id name type } team { id key name } project { name } assignee { id displayName } creator { displayName }
  labels(first: 20) { nodes { name } }`
const TEAM = 'states { nodes { id name type position } } members(first: 100) { nodes { id displayName } }'

/** Linear's numbers, as its own menus list them. */
const PRIORITIES: readonly Choice[] = [
  { id: '1', name: 'Urgent' },
  { id: '2', name: 'High' },
  { id: '3', name: 'Medium' },
  { id: '4', name: 'Low' },
  { id: '0', name: 'No priority' }
]

/** The two lists that belong to the signed-in user hang on `viewer`, the others are filters over every issue. */
const LISTS: Record<string, { from: string; done: boolean }> = {
  assigned: { from: 'viewer.assignedIssues', done: false },
  created: { from: 'viewer.createdIssues', done: false },
  open: { from: 'issues', done: false },
  completed: { from: 'issues', done: true }
}

/** Linear with a personal API token. */
export function open(cred: Credential, api = cred.conn.api_base || API): Service {
  return { issues: new LinearIssues(cred.secret, cred.conn.teams, api), reviews: null, pipelines: null }
}

export async function verify(cred: Credential, api = cred.conn.api_base || API): Promise<string> {
  return strAt(await query(api, cred.secret, 'query CosmoViewer { viewer { displayName } }'), 'viewer.displayName')
}

class LinearIssues implements Issues {
  readonly filters = Object.keys(LISTS)

  constructor(
    private readonly token: string,
    private readonly teams: readonly string[],
    private readonly api: string
  ) {}

  /** Newest change first. */
  async list(filter: string, { group, limit = PAGE, after }: { group?: string | null; limit?: number; after?: string | null } = {}): Promise<IssuePage> {
    const { from, done } = LISTS[filter] ?? LISTS.assigned!
    const [outer, inner] = from.split('.')
    const field = `${inner ?? outer}(first: $first, after: $after, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE} } pageInfo { hasNextPage endCursor } }`
    const data = await this.query(`query CosmoIssues($first: Int, $after: String, $filter: IssueFilter) { ${inner ? `${outer} { ${field} }` : field} }`, {
      first: clampPage(limit),
      after: after ?? null,
      filter: { state: { type: { [done ? 'in' : 'nin']: ['completed', 'canceled'] } }, ...this.inTeams(group) }
    })
    return {
      issues: listAt(data, `${from}.nodes`).map(readIssue),
      next: at(data, `${from}.pageInfo.hasNextPage`) === true ? strAt(data, `${from}.pageInfo.endCursor`) || null : null
    }
  }

  private inTeams(group: string | null | undefined): object {
    if (group) return { team: { id: { eq: group } } }
    return this.teams.length ? { team: { id: { in: this.teams } } } : {}
  }

  async search(text: string, limit = PAGE): Promise<{ issues: Issue[]; note: null }> {
    const data = await this.query(`query CosmoSearch($term: String!, $first: Int) { searchIssues(term: $term, first: $first) { nodes { ${ISSUE} } } }`, {
      term: text,
      first: clampPage(limit)
    })
    return { issues: listAt(data, 'searchIssues.nodes').map(readIssue), note: null }
  }

  async get(id: string): Promise<IssueDetail> {
    const data = await this.query(
      `query CosmoIssue($id: String!) { issue(id: $id) { ${ISSUE} description
        comments(first: 100) { nodes { body createdAt user { displayName } } } team { id key name ${TEAM} } } }`,
      { id }
    )
    const raw = at(data, 'issue')
    if (!raw) throw new IntegrationError('not_found')
    return {
      issue: readIssue(raw),
      body: strAt(raw, 'description'),
      notes: listAt(raw, 'comments.nodes')
        .map((c) => ({ author: strAt(c, 'user.displayName'), body: strAt(c, 'body'), created: strAt(c, 'createdAt') }))
        .sort((a, b) => a.created.localeCompare(b.created)),
      ...readTeam(at(raw, 'team')),
      priorities: [...PRIORITIES],
      warning: null
    }
  }

  async comment(id: string, text: string): Promise<void> {
    await this.write('commentCreate', 'CommentCreateInput', { issueId: id, body: text })
  }

  async update(id: string, change: IssueChange): Promise<void> {
    const assignee = change.assignee === ME ? strAt(await this.query('query CosmoViewer { viewer { id } }'), 'viewer.id') : change.assignee
    await this.write('issueUpdate', 'IssueUpdateInput', { stateId: change.state, assigneeId: assignee, priority: priorityNumber(change.priority) }, id)
  }

  async groups(): Promise<Group[]> {
    const teams = listAt(await this.query('query CosmoTeams { teams(first: 250) { nodes { id key name } } }'), 'teams.nodes').map(readGroup)
    return this.teams.length ? teams.filter((t) => this.teams.includes(t.id)) : teams
  }

  async choices(group: string): Promise<{ states: Issue['state'][]; assignees: Choice[] }> {
    return readTeam(at(await this.query(`query CosmoTeam($id: String!) { team(id: $id) { ${TEAM} } }`, { id: group }), 'team'))
  }

  async create(issue: NewIssue): Promise<{ identifier: string; url: string }> {
    const input = { teamId: issue.group, title: issue.title, description: issue.body?.trim() || undefined, priority: priorityNumber(issue.priority) }
    const made = at(await this.write('issueCreate', 'IssueCreateInput', input, null, 'issue { identifier url }'), 'issue')
    return { identifier: strAt(made, 'identifier'), url: strAt(made, 'url') }
  }

  /** A mutation of Linear's one shape: an input (missing fields stay as they are), and whether it worked. */
  private async write(name: string, type: string, input: object, id: string | null = null, answer = ''): Promise<unknown> {
    const [params, args] = id === null ? ['', ''] : ['$id: String!, ', 'id: $id, ']
    const data = await this.query(`mutation Cosmo(${params}$input: ${type}!) { ${name}(${args}input: $input) { success ${answer} } }`, { id: id ?? undefined, input }, false)
    const result = at(data, name)
    if (at(result, 'success') !== true) throw new IntegrationError('api', `Linear refused ${name}`)
    return result
  }

  private query(text: string, variables: object = {}, safe = true): Promise<unknown> {
    return query(this.api, this.token, text, variables, safe)
  }
}

/** The `data` of a GraphQL answer; its errors come with status 200 or 400. A personal API token goes without `Bearer`. */
async function query(api: string, token: string, text: string, variables: object = {}, safe = true): Promise<unknown> {
  const answer = parseJson(await request({ method: 'POST', url: api, headers: { Authorization: token.trim() }, json: { query: text, variables }, safe, reads: 400 }))
  const error = at(answer, 'errors.0')
  if (error) {
    const code = strAt(error, 'extensions.code') || strAt(error, 'extensions.type')
    throw new IntegrationError(/authentication|forbidden/i.test(code) ? 'unauthorized' : 'api', strAt(error, 'message') || 'Linear error')
  }
  const data = at(answer, 'data')
  if (!data) throw new IntegrationError('parse', 'no data')
  return data
}

const clampPage = (n: number): number => Math.min(100, Math.max(1, n))
const priorityNumber = (id: string | undefined): number | undefined => (id === undefined ? undefined : Number(id))
const phase = (type: string): Phase => (type === 'started' ? 'started' : type === 'completed' || type === 'canceled' ? 'done' : 'open')

const readGroup = (raw: unknown): Group => ({ id: strAt(raw, 'id'), key: strAt(raw, 'key'), name: strAt(raw, 'name') })
const readUser = (raw: unknown): Choice => ({ id: strAt(raw, 'id'), name: strAt(raw, 'displayName') })
const readState = (raw: unknown): Issue['state'] => ({ id: strAt(raw, 'id'), name: strAt(raw, 'name'), phase: phase(strAt(raw, 'type')) })

/** A team's states in the order of its board, and its members. */
function readTeam(raw: unknown): { states: Issue['state'][]; assignees: Choice[] } {
  const states = listAt(raw, 'states.nodes').sort((a, b) => numAt(a, 'position') - numAt(b, 'position'))
  return { states: states.map(readState), assignees: listAt(raw, 'members.nodes').map(readUser) }
}

function readIssue(raw: unknown): Issue {
  const priority = numAt(raw, 'priority')
  return {
    provider: 'linear',
    id: strAt(raw, 'id'),
    identifier: strAt(raw, 'identifier'),
    title: strAt(raw, 'title'),
    url: strAt(raw, 'url'),
    state: readState(at(raw, 'state')),
    priority: PRIORITIES.find((p) => p.id === String(priority) && priority > 0) ?? null,
    assignee: at(raw, 'assignee') ? readUser(at(raw, 'assignee')) : null,
    author: strAt(raw, 'creator.displayName'),
    labels: listAt(raw, 'labels.nodes').map((l) => strAt(l, 'name')),
    group: at(raw, 'team') ? readGroup(at(raw, 'team')) : null,
    project: strAt(raw, 'project.name'),
    type: '',
    branch: strAt(raw, 'branchName'),
    updated: strAt(raw, 'updatedAt')
  }
}

/** `urgent | high | medium | low | none`, or Linear's number, as the id of a priority. */
export function parsePriority(text: string): string | null {
  const word = text.trim().toLowerCase()
  const names: Record<string, string> = { normal: '3', none: '0' }
  return names[word] ?? PRIORITIES.find((p) => p.id === word || p.name.toLowerCase() === word)?.id ?? null
}

/** The identifier in `eng-12` or in the address of a Linear issue. */
export function parseIdentifier(text: string): string | null {
  const link = workItems.parse(text.trim())
  if (link?.source === 'linear') return link.key
  return /^[a-z][a-z0-9]*-\d+$/i.test(text.trim()) ? text.trim().toUpperCase() : null
}
