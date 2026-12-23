import { boolAt, listAt, numAt, strAt } from '../gh/shape'
import { t } from '../i18n'
import type { Credential } from './connections'
import { IntegrationError } from './errors'
import type { Repo } from './forge'
import { allPages, HttpRest, type Rest } from './http'
import { Check, parts, type Review, type ReviewDetail, type Reviews, type Service } from './service'

/** Gitea gives at most 50 of anything at once. */
const PAGE = 50
const MAX = 200

function rest(web: string, secret: string, path: string): Rest {
  const api = `${web.replace(/\/api\/v1$/i, '')}/api/v1`
  return new HttpRest(api + path, { Authorization: `token ${secret.trim()}` })
}

/** Gitea or Forgejo with a token. */
export function open(repo: Repo, { conn, secret }: Credential): Service {
  return { issues: null, reviews: new PullRequests(rest(conn.url || repo.web, secret, `/repos/${repo.path}`)), pipelines: null }
}

export async function verify({ conn, secret }: Credential): Promise<string> {
  if (!conn.url) throw new IntegrationError('api', t('integrations.bad_url'))
  const me = await rest(conn.url, secret, '').get('/user')
  return strAt(me, 'full_name') || strAt(me, 'login')
}

class PullRequests implements Reviews {
  constructor(private readonly rest: Rest) {}

  async list(): Promise<Review[]> {
    const page = async (n: number): Promise<unknown[]> => list(await this.rest.get(`/pulls?state=open&sort=recentupdate&limit=${PAGE}&page=${n}`))
    return (await allPages(PAGE, MAX, page)).map(readReview)
  }

  async get(number: number): Promise<ReviewDetail> {
    const comments = this.rest.get(`/issues/${number}/comments`)
    comments.catch(() => {})
    const raw = await this.rest.get(`/pulls/${number}`)
    const sha = strAt(raw, 'head.sha')
    const [status, notes, warning] = await parts([sha ? this.rest.get(`/commits/${sha}/status`) : Promise.resolve(null), null], [comments, null])
    return {
      review: readReview(raw),
      body: strAt(raw, 'body'),
      checks: listAt(status, 'statuses').map((s) => Check.of(strAt(s, 'status') || strAt(s, 'state'), { name: strAt(s, 'context'), url: strAt(s, 'target_url') })),
      notes: list(notes).map((n) => ({ author: strAt(n, 'user.login'), body: strAt(n, 'body'), created: strAt(n, 'created_at') })),
      warning
    }
  }

  async comment(number: number, text: string): Promise<void> {
    await this.rest.send('POST', `/issues/${number}/comments`, { body: text })
  }
}

const list = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : [])

function readReview(raw: unknown): Review {
  const title = strAt(raw, 'title')
  return {
    number: numAt(raw, 'number'),
    title,
    state: boolAt(raw, 'merged') ? 'merged' : strAt(raw, 'state') === 'closed' ? 'closed' : boolAt(raw, 'draft') || /^(wip:|\[wip\])/i.test(title) ? 'draft' : 'open',
    author: strAt(raw, 'user.login'),
    source: strAt(raw, 'head.ref'),
    target: strAt(raw, 'base.ref'),
    url: strAt(raw, 'html_url'),
    updated: strAt(raw, 'updated_at')
  }
}
