/** What Cosmo changes on GitHub, and the richer reads of the pull request page, the issue dialog, the Checks panel and the settings. */
import { logTail } from '../gh'
import { gh, GhError, ghJson, mutate } from '../gh/run'
import { numAt } from '../gh/shape'
import { t } from '../i18n'

export * from './merge'
export { filePatch, prDiff, prFiles, setViewed, type PrFile } from './files'
export { openPrForHead, registerStack, stack, Stack, type Layer } from './stacks'
export { REACTIONS } from './reactions'
export { react, timeline, type TimelineItem } from './timeline'

const act =
  (...command: string[]) =>
  async (cwd: string, number: number): Promise<void> => {
    await gh(cwd, [...command, String(number)])
  }

export const markReady = act('pr', 'ready')
export const closePr = act('pr', 'close')
export const reopenPr = act('pr', 'reopen')
export const closeIssue = act('issue', 'close')
export const reopenIssue = act('issue', 'reopen')

const comment =
  (on: 'pr' | 'issue') =>
  async (cwd: string, number: number, body: string): Promise<void> => {
    await gh(cwd, [on, 'comment', String(number), '--body-file', '-'], { input: body })
  }

/** A conversation comment. */
export const commentPr = comment('pr')
export const commentIssue = comment('issue')

/** Reply in a review thread. */
export async function replyToThread(cwd: string, threadId: string, body: string): Promise<void> {
  const reply = 'mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}'
  await mutate(cwd, reply, { id: threadId, body })
}

export async function editIssue(cwd: string, number: number, title: string, body: string): Promise<void> {
  if (!title.trim()) throw new GhError('other', t('pr.err_invalid'))
  await gh(cwd, ['issue', 'edit', String(number), '--title', title.trim(), '--body-file', '-'], { input: body })
}

/** The Actions job id in a check's link (`…/actions/runs/1/job/2` → 2). */
export function jobId(url: string): number | null {
  const id = /\/jobs?\/(\d+)(?:[/?#]|$)/.exec(url)?.[1]
  return id ? Number(id) : null
}

/** The last lines of a job's log: of its failed steps when it failed, otherwise of the whole log. `isFine`: it is known that none failed. */
export async function jobLog(cwd: string, job: number, isFine = false): Promise<string> {
  const view = ['run', 'view', '--job', String(job)]
  const failed = isFine ? '' : await logTail(cwd, [...view, '--log-failed']).catch(() => '')
  return failed.trim() ? failed : logTail(cwd, [...view, '--log'])
}

export interface Bucket {
  limit: number
  remaining: number
  /** Unix seconds when it refills. */
  reset: number
}

export interface RateLimit {
  core: Bucket
  search: Bucket
  graphql: Bucket
}

/** Remaining REST, Search and GraphQL quota (asking does not count against it). */
export const rateLimit = async (cwd: string): Promise<RateLimit> => parseRateLimit(await ghJson(cwd, ['api', 'rate_limit']))

export function parseRateLimit(answer: unknown): RateLimit {
  const bucket = (name: string): Bucket => ({
    limit: numAt(answer, `resources.${name}.limit`),
    remaining: numAt(answer, `resources.${name}.remaining`),
    reset: numAt(answer, `resources.${name}.reset`)
  })
  return { core: bucket('core'), search: bucket('search'), graphql: bucket('graphql') }
}
