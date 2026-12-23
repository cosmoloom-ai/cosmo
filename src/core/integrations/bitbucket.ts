import { boolAt, listAt, numAt, strAt } from '../gh/shape'
import type { Credential } from './connections'
import type { Repo } from './forge'
import { allPages, authorization, HttpRest, type Rest } from './http'
import { Check, parts, type Review, type ReviewDetail, type Reviews, type Service } from './service'

const API = 'https://api.bitbucket.org'
/** The most pull requests Bitbucket gives at once; comments and statuses come 100 at a time. */
const PAGE = 50
const MAX = 200

const rest = ({ conn, secret }: Credential, path: string): Rest => new HttpRest(`${conn.url || API}/2.0${path}`, { Authorization: authorization(conn.email, secret) })

/** Bitbucket Cloud with an email and API token, or an access token. */
export function open(repo: Repo, cred: Credential): Service {
  return { issues: null, reviews: new PullRequests(rest(cred, `/repositories/${repo.path}`)), pipelines: null }
}

export async function verify(cred: Credential): Promise<string> {
  const me = await rest(cred, '').get('/user')
  return strAt(me, 'display_name') || strAt(me, 'username')
}

class PullRequests implements Reviews {
  constructor(private readonly rest: Rest) {}

  private pages(path: string, size: number): Promise<unknown[]> {
    return allPages(size, MAX, async (n) => listAt(await this.rest.get(`${path}pagelen=${size}&page=${n}`), 'values'))
  }

  async list(): Promise<Review[]> {
    return (await this.pages('/pullrequests?state=OPEN&sort=-updated_on&', PAGE)).map(readReview)
  }

  async get(number: number): Promise<ReviewDetail> {
    const path = `/pullrequests/${number}`
    const [raw, [checks, notes, warning]] = await Promise.all([
      this.rest.get(path),
      parts([this.pages(`${path}/statuses?`, 100), []], [this.rest.get(`${path}/comments?sort=-created_on&pagelen=100`), null])
    ])
    return {
      review: readReview(raw),
      body: strAt(raw, 'description'),
      checks: checks.map((c) => Check.of(strAt(c, 'state'), { name: strAt(c, 'name') || strAt(c, 'key'), url: strAt(c, 'url') })),
      notes: listAt(notes, 'values')
        .filter((n) => !boolAt(n, 'deleted'))
        .map((n) => ({ author: strAt(n, 'user.display_name'), body: strAt(n, 'content.raw'), created: strAt(n, 'created_on') }))
        .reverse(),
      warning
    }
  }

  async comment(number: number, text: string): Promise<void> {
    await this.rest.send('POST', `/pullrequests/${number}/comments`, { content: { raw: text } })
  }
}

function readReview(raw: unknown): Review {
  const state = strAt(raw, 'state')
  return {
    number: numAt(raw, 'id'),
    title: strAt(raw, 'title'),
    state: state === 'MERGED' ? 'merged' : state === 'DECLINED' || state === 'SUPERSEDED' ? 'closed' : boolAt(raw, 'draft') ? 'draft' : 'open',
    author: strAt(raw, 'author.display_name'),
    source: strAt(raw, 'source.branch.name'),
    target: strAt(raw, 'destination.branch.name'),
    url: strAt(raw, 'links.html.href'),
    updated: strAt(raw, 'updated_on')
  }
}
