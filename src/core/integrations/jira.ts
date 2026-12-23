import { at, boolAt, listAt, numAt, strAt } from '../gh/shape'
import { t } from '../i18n'
import { fromAdf, toAdf } from './adf'
import type { Connection, Credential } from './connections'
import { IntegrationError } from './errors'
import { authorization, HttpRest, requestJson, type Rest } from './http'
import { ME, parts, type Group, type Issue, type IssueChange, type IssueDetail, type IssuePage, type Issues, type NewIssue, type Phase, type Service } from './service'
import { normalizeUrl } from './urls'

const FIELDS = ['summary', 'status', 'priority', 'assignee', 'reporter', 'issuetype', 'project', 'updated', 'labels']
const PAGE = 50
const GATEWAY = 'https://api.atlassian.com'

/** Conditions of the lists there are; `done` closes them. */
const LISTS: Record<string, { who: string | null; done: boolean }> = {
  assigned: { who: 'assignee', done: false },
  reported: { who: 'reporter', done: false },
  all: { who: null, done: false },
  done: { who: 'assignee', done: true }
}

const ORDER = 'ORDER BY updated DESC'

/** Jira Cloud (REST v3; email and API token, or a scoped token through the gateway) or Server and Data Center (REST v2; access token, or user name and password). */
export function open({ conn, secret }: Credential): Service {
  return { issues: new JiraIssues(siteOf(conn), conn.server, rest(conn, secret)), reviews: null, pipelines: null }
}

/** The account's name, and the gateway's address when the token does not work on the site itself. */
export async function verify({ conn, secret }: Credential, gateway = GATEWAY): Promise<Partial<Connection>> {
  const url = siteOf(conn)
  const on = async (base: string): Promise<Partial<Connection>> => {
    const me = await rest({ ...conn, url, api_base: base }, secret).get('/myself')
    return { url, api_base: base, account: strAt(me, 'displayName') || strAt(me, 'emailAddress') || strAt(me, 'name') }
  }
  if (conn.server) return on('')
  if (conn.email.trim()) {
    try {
      return await on('')
    } catch (e) {
      // A scoped token is refused by the site.
      if (!(e instanceof IntegrationError && e.kind === 'unauthorized')) throw e
    }
  }
  const cloudId = strAt(await requestJson({ url: `${url}/_edge/tenant_info` }), 'cloudId')
  if (!/^[\w-]+$/.test(cloudId)) throw new IntegrationError('parse', 'no cloudId')
  return on(`${gateway}/ex/jira/${cloudId}`)
}

/** Cloud sites are a host only; people paste the address of a board. */
function siteOf(conn: Connection): string {
  const url = normalizeUrl(conn.url)
  if (!url) throw new IntegrationError('api', t('integrations.bad_url'))
  return conn.server ? url : new URL(url).origin
}

function rest(conn: Connection, secret: string): Rest {
  const base = (!conn.server && conn.api_base) || siteOf(conn)
  return new HttpRest(`${base}/rest/api/${conn.server ? 2 : 3}`, { Authorization: authorization(conn.email, secret) })
}

class JiraIssues implements Issues {
  readonly filters = Object.keys(LISTS)

  constructor(
    private readonly site: string,
    private readonly server: boolean,
    private readonly rest: Rest
  ) {}

  async list(filter: string, { group, limit = PAGE, after }: { group?: string | null; limit?: number; after?: string | null } = {}): Promise<IssuePage> {
    const { who, done } = LISTS[filter] ?? LISTS.assigned!
    const clauses = [who && `${who} = currentUser()`, group && `project = ${quoted(group)}`]
    // Cloud refuses a query without a bound.
    if (!who && !group && !this.server) {
      const projects = await this.groups()
      if (!projects.length) return { issues: [], next: null }
      clauses.push(`project in (${projects.map((p) => quoted(p.key)).join(', ')})`)
    }
    const jql = (state: string): string => `${[...clauses.filter(Boolean), state].join(' AND ')} ${ORDER}`
    try {
      return await this.query(jql(done ? 'statusCategory = Done' : 'statusCategory != Done'), limit, after)
    } catch (e) {
      // Old servers have no status categories.
      if (!this.server || !(e instanceof IntegrationError && e.detail.includes('statusCategory'))) throw e
      return this.query(jql(done ? 'resolution IS NOT EMPTY' : 'resolution = Unresolved'), limit, after)
    }
  }

  private async query(jql: string, limit: number, after?: string | null): Promise<IssuePage> {
    const maxResults = Math.min(100, Math.max(1, limit))
    const params = new URLSearchParams({ jql, maxResults: String(maxResults), fields: FIELDS.join(',') })
    if (after) params.set(this.server ? 'startAt' : 'nextPageToken', after)
    const answer = await this.rest.get(`${this.server ? '/search' : '/search/jql'}?${params}`)
    const issues = listAt(answer, 'issues').map((raw) => this.readIssue(raw))
    return { issues, next: this.server ? nextStart(answer, issues.length) : strAt(answer, 'nextPageToken') || null }
  }

  /** JQL as JQL (as text when Jira refuses it, with its reason), else the issue with that key, else text. */
  async search(text: string, limit = PAGE): Promise<{ issues: Issue[]; note: string | null }> {
    const input = text.trim()
    let note: string | null = null
    const jql = looksLikeJql(input) ? input : isKey(input) ? `key = ${quoted(input.toUpperCase())}` : null
    if (jql) {
      try {
        const { issues } = await this.query(jql, limit)
        if (issues.length || jql === input) return { issues, note }
      } catch (e) {
        if (!(e instanceof IntegrationError && e.status === 400)) throw e
        if (jql === input) note = e.detail.replace(/^HTTP 400:? ?/, '')
      }
    }
    const words = textJql(input)
    return { issues: words ? (await this.query(words, limit)).issues : [], note }
  }

  async get(key: string): Promise<IssueDetail> {
    const path = issuePath(key)
    const [raw, [transitions, priorities, warning]] = await Promise.all([
      this.rest.get(`${path}?fields=${[...FIELDS, 'description', 'comment'].join(',')}`),
      parts([this.rest.get(`${path}/transitions`), null], [this.rest.get('/priority'), null])
    ])
    const issue = this.readIssue(raw)
    return {
      issue,
      body: richText(at(raw, 'fields.description')),
      notes: listAt(raw, 'fields.comment.comments').map((c) => ({ author: strAt(c, 'author.displayName'), body: richText(at(c, 'body')), created: strAt(c, 'created') })),
      states: listAt(transitions, 'transitions').map((step) => ({ id: strAt(step, 'id'), name: stepName(strAt(step, 'name'), strAt(step, 'to.name')) })),
      assignees: [],
      priorities: (Array.isArray(priorities) ? priorities : []).map((p) => ({ id: strAt(p, 'name'), name: strAt(p, 'name') })),
      warning
    }
  }

  async comment(key: string, text: string): Promise<void> {
    await this.rest.send('POST', `${issuePath(key)}/comment`, { body: this.richBody(text) })
  }

  async update(key: string, change: IssueChange): Promise<void> {
    const path = issuePath(key)
    if (change.assignee !== undefined) {
      const user = this.server ? 'name' : 'accountId'
      const id = change.assignee === ME ? strAt(await this.rest.get('/myself'), user) : change.assignee
      await this.rest.send('PUT', `${path}/assignee`, { [user]: id })
    }
    if (change.priority !== undefined) await this.rest.send('PUT', path, { fields: { priority: { name: change.priority } } })
    if (change.state !== undefined) await this.rest.send('POST', `${path}/transitions`, { transition: { id: change.state } })
  }

  /** The projects, on Cloud those with the latest changes first. */
  async groups(): Promise<Group[]> {
    const answer = await this.rest.get(this.server ? '/project' : '/project/search?maxResults=100&orderBy=-lastIssueUpdatedTime')
    const list = Array.isArray(answer) ? answer : listAt(answer, 'values')
    return list.map((p) => ({ id: strAt(p, 'key'), key: strAt(p, 'key'), name: strAt(p, 'name') }))
  }

  async types(project: string): Promise<string[]> {
    const answer = await this.rest.get(`/issue/createmeta/${encodeURIComponent(project)}/issuetypes`)
    const types = at(answer, 'issueTypes') ? listAt(answer, 'issueTypes') : listAt(answer, 'values')
    return types.filter((type) => !boolAt(type, 'subtask')).map((type) => strAt(type, 'name'))
  }

  async create(issue: NewIssue): Promise<{ identifier: string; url: string }> {
    const answer = await this.rest.send('POST', '/issue', {
      fields: {
        project: { key: issue.group },
        summary: issue.title,
        issuetype: { name: issue.type || 'Task' },
        description: issue.body?.trim() ? this.richBody(issue.body) : undefined,
        priority: issue.priority ? { name: issue.priority } : undefined
      }
    })
    const identifier = strAt(answer, 'key')
    if (!identifier) throw new IntegrationError('parse', 'no key')
    return { identifier, url: `${this.site}/browse/${identifier}` }
  }

  private richBody(text: string): unknown {
    return this.server ? text : toAdf(text)
  }

  private readIssue(raw: unknown): Issue {
    const field = (path: string): string => strAt(raw, `fields.${path}`)
    const key = strAt(raw, 'key')
    return {
      provider: 'jira',
      id: key,
      identifier: key,
      title: field('summary'),
      url: `${this.site}/browse/${key}`,
      state: { id: field('status.id'), name: field('status.name'), phase: PHASES[field('status.statusCategory.key')] ?? 'open' },
      priority: field('priority.name') ? { id: field('priority.name'), name: field('priority.name') } : null,
      assignee: at(raw, 'fields.assignee') ? { id: field('assignee.accountId') || field('assignee.name'), name: field('assignee.displayName') } : null,
      author: field('reporter.displayName'),
      labels: listAt(raw, 'fields.labels').map(String),
      group: { id: field('project.key'), key: field('project.key'), name: field('project.name') },
      project: '',
      type: field('issuetype.name'),
      branch: '',
      updated: field('updated')
    }
  }
}

const PHASES: Record<string, Phase> = { new: 'open', indeterminate: 'started', done: 'done' }

const issuePath = (key: string): string => `/issue/${encodeURIComponent(key)}`
const quoted = (text: string): string => `"${text.replace(/["\\]/g, '')}"`
const richText = (value: unknown): string => (typeof value === 'string' ? value : value ? fromAdf(value) : '')
const stepName = (name: string, to: string): string => (to && to !== name ? `${name} → ${to}` : name)

function nextStart(answer: unknown, got: number): string | null {
  const end = numAt(answer, 'startAt') + got
  return got > 0 && end < numAt(answer, 'total') ? String(end) : null
}

const JQL =
  /[=~<>]|(?:^|[^\w-])(?:was|changed)(?:$|[^\w-])|(?:^|[^\w-])in(?:\s+[a-z_][\w.]*|\s*"[^"]+"|\s*'[^']+')?\s*\(|(?:^|[^\w-])is\s+(?:not\s+)?(?:empty|null)(?:$|[^\w-])|^order\s+by\b/i

/** An operator, `was`, `changed`, `in (…)`, `is [not] empty`, or a leading `ORDER BY`. */
const looksLikeJql = (text: string): boolean => JQL.test(text.trim())

const isKey = (text: string): boolean => /^[a-z]\w*-\d+$/i.test(text)

/** A text search: the characters of Jira's own text syntax become spaces, and the last word may go on. Empty without words. */
function textJql(text: string): string {
  const words = text.replace(/[-+&|!(){}[\]^"~*?:\\/]/g, ' ').trim().split(/\s+/).join(' ').toLowerCase()
  if (!words) return ''
  return `text ~ "${words}${/[\p{L}\p{N}']$/u.test(words) ? '*' : ''}"`
}
