import os from 'node:os'
import { userAsked } from '../git_trust'
import { at, boolAt, listAt, numAt, strAt } from '../gh/shape'
import { t } from '../i18n'
import * as process from '../process'
import { clip } from '../session/types'
import { reason } from '../util/paths'
import type { Connection, Credential } from './connections'
import { IntegrationError } from './errors'
import type { Repo } from './forge'
import { allPages, HttpRest, parseJson, type Method, type Rest } from './http'
import { Check, checkState, parts, type Issue, type IssueDetail, type IssuePage, type Issues, type Note, type Pipeline, type Pipelines, type Review, type ReviewDetail, type Reviews, type Service } from './service'
import { hostOf } from './urls'

const CLOUD = 'https://gitlab.com'
const PAGE = 100
const MAX_JOBS = 1000
const LOG_BYTES = 512 * 1024
const LOG_LINES = 400
const GLAB_LIMIT = 20_000
const GLAB_ENV = { GLAB_NO_PROMPT: '1', NO_COLOR: '1', GLAB_CHECK_UPDATE: 'false' }

const api = (conn: Connection): string => `${conn.url || CLOUD}/api/v4`
const token = (secret: string): Record<string, string> => ({ 'PRIVATE-TOKEN': secret.trim() })

/** GitLab, through a personal access token or the signed-in `glab`. */
export function open(repo: Repo, cred: Credential, root: string): Service {
  const project = `/projects/${encodeURIComponent(repo.path)}`
  const rest = cred.conn.auth !== 'cli' ? new HttpRest(api(cred.conn) + project, token(cred.secret)) : new Glab(repo.host, root, project)
  const pipelines = new GitLabPipelines(rest)
  return { issues: new GitLabIssues(rest), reviews: new MergeRequests(rest, pipelines), pipelines }
}

export async function verify({ conn, secret }: Credential): Promise<string> {
  const rest = conn.auth === 'cli' ? new Glab(hostOf(conn.url || CLOUD), os.tmpdir(), '') : new HttpRest(api(conn), token(secret))
  // The user pressed Connect; `glab` finds no repository in this folder.
  return strAt(await userAsked(() => rest.get('/user')), 'username')
}

/** GitLab's API through `glab api`, which signs the calls. */
class Glab implements Rest {
  constructor(
    private readonly host: string,
    private readonly cwd: string,
    private readonly prefix: string
  ) {}

  async get(path: string): Promise<unknown> {
    return parseJson(await this.run('GET', path, []))
  }

  async send(method: Exclude<Method, 'GET'>, path: string, json: unknown): Promise<unknown> {
    const fields = Object.entries(json as Record<string, unknown>).flatMap(([key, value]) => ['-f', `${key}=${String(value)}`])
    const body = await this.run(method, path, fields)
    return body.trim() ? parseJson(body) : null
  }

  tail(path: string, bytes: number): Promise<string> {
    return this.run('GET', path, [], bytes)
  }

  private async run(method: Method, path: string, fields: string[], tail?: number): Promise<string> {
    if (!process.which('glab')) throw new IntegrationError('tool', t('integrations.glab_missing'))
    const args = ['api', '--hostname', this.host, '-X', method, (this.prefix + path).slice(1), ...fields]
    try {
      return await process.run('glab', args, { cwd: this.cwd, env: GLAB_ENV, limit: GLAB_LIMIT, tail })
    } catch (e) {
      throw glabError(e)
    }
  }
}

function glabError(e: unknown): IntegrationError {
  if (!(e instanceof process.RunError)) return new IntegrationError('tool', reason(e))
  if (e.kind === 'timed_out') return new IntegrationError('network', 'timed out')
  if (e.kind !== 'failed') return new IntegrationError('tool', e.message)
  const line = clip(e.message.split('\n')[0]!, 160)
  if (/\b401\b|unauthorized|not logged|glab auth login/i.test(e.message)) return new IntegrationError('unauthorized', line)
  return /\b404\b/.test(e.message) ? new IntegrationError('not_found') : new IntegrationError('api', line)
}

class GitLabIssues implements Issues {
  readonly filters = ['open', 'assigned']

  constructor(private readonly rest: Rest) {}

  list(filter: string, { limit = 50, after }: { limit?: number; after?: string | null } = {}): Promise<IssuePage> {
    return this.page(filter === 'assigned' ? 'scope=assigned_to_me' : 'scope=all', limit, Number(after ?? 1))
  }

  async search(text: string, limit = 50): Promise<{ issues: Issue[]; note: null }> {
    const { issues } = await this.page(`scope=all&search=${encodeURIComponent(text)}`, limit, 1)
    return { issues, note: null }
  }

  private async page(query: string, limit: number, page: number): Promise<IssuePage> {
    const issues = list(await this.rest.get(`/issues?state=opened&order_by=updated_at&per_page=${limit}&page=${page}&${query}`)).map(readIssue)
    return { issues, next: issues.length < limit ? null : String(page + 1) }
  }

  async get(id: string): Promise<IssueDetail> {
    const [raw, [notes, warning]] = await Promise.all([this.rest.get(`/issues/${id}`), parts([latestNotes(this.rest, `/issues/${id}`), []])])
    return { issue: readIssue(raw), body: strAt(raw, 'description'), notes, states: [], assignees: [], priorities: [], warning }
  }

  async comment(id: string, text: string): Promise<void> {
    await this.rest.send('POST', `/issues/${id}/notes`, { body: text })
  }
}

class MergeRequests implements Reviews {
  constructor(
    private readonly rest: Rest,
    private readonly pipelines: GitLabPipelines
  ) {}

  async list(): Promise<Review[]> {
    return list(await this.rest.get(`/merge_requests?state=opened&order_by=updated_at&per_page=${PAGE}`)).map(readReview)
  }

  async get(number: number): Promise<ReviewDetail> {
    const path = `/merge_requests/${number}`
    const notes = latestNotes(this.rest, path)
    notes.catch(() => {})
    const raw = await this.rest.get(path)
    const pipeline = numAt(raw, 'head_pipeline.id')
    const [checks, said, warning] = await parts([pipeline ? this.pipelines.jobs(pipeline) : Promise.resolve([]), []], [notes, []])
    return { review: readReview(raw), body: strAt(raw, 'description'), checks, notes: said, warning }
  }

  async comment(number: number, text: string): Promise<void> {
    await this.rest.send('POST', `/merge_requests/${number}/notes`, { body: text })
  }

  /** GitLab keeps "draft" in the title, so it is read fresh: it may have been edited since. */
  async markReady(number: number): Promise<void> {
    const path = `/merge_requests/${number}`
    await this.rest.send('PUT', path, { title: withoutDraft(strAt(await this.rest.get(path), 'title')) })
  }

  async setOpen(number: number, open: boolean): Promise<void> {
    await this.rest.send('PUT', `/merge_requests/${number}`, { state_event: open ? 'reopen' : 'close' })
  }
}

class GitLabPipelines implements Pipelines {
  constructor(private readonly rest: Rest) {}

  async list(): Promise<Pipeline[]> {
    return list(await this.rest.get('/pipelines?per_page=50&order_by=id&sort=desc')).map(readPipeline)
  }

  /** The jobs in the order they run, with those that start other pipelines. */
  async jobs(pipeline: number): Promise<Check[]> {
    const pages = (what: string): Promise<unknown[]> =>
      allPages(PAGE, MAX_JOBS, async (n) => list(await this.rest.get(`/pipelines/${pipeline}/${what}?per_page=${PAGE}&page=${n}`)))
    const [jobs, bridges] = await Promise.all([pages('jobs'), pages('bridges')])
    return [...jobs.map(readJob), ...bridges.map(readBridge)].sort((a, b) => a.id - b.id)
  }

  async log(job: number): Promise<string> {
    const text = await this.rest.tail(`/jobs/${job}/trace`, LOG_BYTES)
    return text.trimEnd().split(/\r?\n/).slice(-LOG_LINES).join('\n')
  }
}

const list = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : [])

/** The newest comments, oldest first, without what GitLab itself notes ("added 1 commit"). */
async function latestNotes(rest: Rest, item: string): Promise<Note[]> {
  const notes = list(await rest.get(`${item}/notes?sort=desc&order_by=created_at&per_page=${PAGE}`)).filter((n) => !boolAt(n, 'system'))
  return notes.map((n) => ({ author: strAt(n, 'author.username'), body: strAt(n, 'body'), created: strAt(n, 'created_at') })).reverse()
}

function readIssue(raw: unknown): Issue {
  const [assignee] = listAt(raw, 'assignees')
  const open = strAt(raw, 'state') === 'opened'
  const iid = String(numAt(raw, 'iid'))
  return {
    provider: 'gitlab',
    id: iid,
    identifier: `#${iid}`,
    title: strAt(raw, 'title'),
    url: strAt(raw, 'web_url'),
    state: { id: strAt(raw, 'state'), name: strAt(raw, 'state'), phase: open ? 'open' : 'done' },
    priority: null,
    assignee: assignee ? { id: String(numAt(assignee, 'id')), name: strAt(assignee, 'username') } : null,
    author: strAt(raw, 'author.username'),
    labels: listAt(raw, 'labels').map(String),
    group: null,
    project: '',
    type: '',
    branch: '',
    updated: strAt(raw, 'updated_at')
  }
}

function readReview(raw: unknown): Review {
  const state = strAt(raw, 'state')
  const draft = boolAt(raw, 'draft') || boolAt(raw, 'work_in_progress')
  return {
    number: numAt(raw, 'iid'),
    title: strAt(raw, 'title'),
    state: state === 'merged' ? 'merged' : state === 'closed' ? 'closed' : draft ? 'draft' : 'open',
    author: strAt(raw, 'author.username'),
    source: strAt(raw, 'source_branch'),
    target: strAt(raw, 'target_branch'),
    url: strAt(raw, 'web_url'),
    updated: strAt(raw, 'updated_at')
  }
}

const readJob = (raw: unknown): Check =>
  Check.of(strAt(raw, 'status'), { id: numAt(raw, 'id'), name: strAt(raw, 'name'), stage: strAt(raw, 'stage'), url: strAt(raw, 'web_url') })

/** A job that starts another pipeline is as that pipeline is. */
function readBridge(raw: unknown): Check {
  const started = at(raw, 'downstream_pipeline')
  const job = readJob(raw)
  return { ...job, bridge: true, ...(started ? { state: checkState(strAt(started, 'status')), url: strAt(started, 'web_url') || job.url } : {}) }
}

function readPipeline(raw: unknown): Pipeline {
  const status = strAt(raw, 'status')
  return {
    id: numAt(raw, 'id'),
    status,
    state: checkState(status),
    reference: strAt(raw, 'ref'),
    sha: strAt(raw, 'sha'),
    source: strAt(raw, 'source'),
    url: strAt(raw, 'web_url'),
    updated: strAt(raw, 'updated_at')
  }
}

/** `Draft: [WIP] Add it` → `Add it`. */
const withoutDraft = (title: string): string => title.trim().replace(/^(?:(?:draft:|\[draft\]|\(draft\)|wip:|\[wip\])\s*)+/i, '')
