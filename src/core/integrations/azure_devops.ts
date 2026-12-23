import { boolAt, listAt, numAt, strAt } from '../gh/shape'
import type { Credential } from './connections'
import type { Repo } from './forge'
import { allPages, HttpRest, requestJson, type Rest } from './http'
import { Check, parts, type Note, type Review, type ReviewDetail, type Reviews, type Service } from './service'

/** The oldest version with all that is used here: Azure DevOps Server lags behind the cloud. */
const VERSION = 'api-version=6.0'
const PROFILE = `https://app.vssps.visualstudio.com/_apis/profile/profiles/me?${VERSION}`
const PAGE = 100
const MAX = 200

/** The token is a password without a user; without the second header a refused one leads to a sign-in page. */
const headers = (secret: string): Record<string, string> => ({
  Authorization: `Basic ${Buffer.from(`:${secret.trim()}`).toString('base64')}`,
  'X-TFS-FedAuthRedirect': 'Suppress'
})

/** Azure DevOps Services, or a Server's collection, with a personal access token. */
export function open(repo: Repo, { secret }: Credential): Service {
  const [project, name] = repo.path.split('/').map(encodeURIComponent)
  return { issues: null, reviews: new PullRequests(repo.url, new HttpRest(`${repo.web}/${project}/_apis/git/repositories/${name}/pullrequests`, headers(secret))), pipelines: null }
}

export async function verify({ conn, secret }: Credential): Promise<string> {
  if (!conn.url) return strAt(await requestJson({ url: PROFILE, headers: headers(secret) }), 'displayName')
  return strAt(await requestJson({ url: `${conn.url}/_apis/connectionData`, headers: headers(secret) }), 'authenticatedUser.providerDisplayName')
}

class PullRequests implements Reviews {
  constructor(
    private readonly web: string,
    private readonly rest: Rest
  ) {}

  async list(): Promise<Review[]> {
    const page = async (n: number): Promise<unknown[]> =>
      listAt(await this.rest.get(`?searchCriteria.status=active&$top=${PAGE}&$skip=${(n - 1) * PAGE}&${VERSION}`), 'value')
    return (await allPages(PAGE, MAX, page)).map((raw) => this.readReview(raw))
  }

  async get(number: number): Promise<ReviewDetail> {
    const [raw, [statuses, threads, warning]] = await Promise.all([
      this.rest.get(`/${number}?${VERSION}`),
      parts([this.rest.get(`/${number}/statuses?${VERSION}`), null], [this.rest.get(`/${number}/threads?${VERSION}`), null])
    ])
    return { review: this.readReview(raw), body: strAt(raw, 'description'), checks: readChecks(statuses), notes: readNotes(threads), warning }
  }

  async comment(number: number, text: string): Promise<void> {
    await this.rest.send('POST', `/${number}/threads?${VERSION}`, { comments: [{ parentCommentId: 0, content: text, commentType: 1 }], status: 1 })
  }

  private readReview(raw: unknown): Review {
    const status = strAt(raw, 'status')
    const number = numAt(raw, 'pullRequestId')
    const branch = (name: string): string => strAt(raw, name).replace(/^refs\/heads\//, '')
    return {
      number,
      title: strAt(raw, 'title'),
      state: status === 'completed' ? 'merged' : status === 'abandoned' ? 'closed' : boolAt(raw, 'isDraft') ? 'draft' : 'open',
      author: strAt(raw, 'createdBy.displayName'),
      source: branch('sourceRefName'),
      target: branch('targetRefName'),
      url: `${this.web}/pullrequest/${number}`,
      updated: strAt(raw, 'closedDate') || strAt(raw, 'creationDate')
    }
  }
}

/** A status is posted anew for every push: the last one of each name counts. */
function readChecks(answer: unknown): Check[] {
  const latest = new Map<string, unknown>()
  for (const status of listAt(answer, 'value').sort((a, b) => numAt(a, 'id') - numAt(b, 'id'))) {
    const name = [strAt(status, 'context.genre'), strAt(status, 'context.name')].filter(Boolean).join('/') || strAt(status, 'description')
    latest.set(name, status)
  }
  return [...latest].map(([name, status]) => Check.of(strAt(status, 'state'), { name, url: strAt(status, 'targetUrl') }))
}

function readNotes(answer: unknown): Note[] {
  return listAt(answer, 'value')
    .flatMap((thread) => listAt(thread, 'comments'))
    .filter((c) => strAt(c, 'commentType') !== 'system' && !boolAt(c, 'isDeleted'))
    .map((c) => ({ author: strAt(c, 'author.displayName'), body: strAt(c, 'content'), created: strAt(c, 'publishedDate') }))
    .sort((a, b) => a.created.localeCompare(b.created))
}
