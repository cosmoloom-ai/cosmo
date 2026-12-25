/**
 * GitHub pull requests, issues and CI runs through the `gh` CLI. Every call has a time limit and never prompts; a failure is a `GhError`
 * the UI shows as one quiet line (`gh` missing, signed out, no GitHub remote, too slow). What changes something on GitHub is in
 * `gh_actions`, except opening a pull request (`createPr`).
 */
import { stripVTControlCharacters } from 'node:util'
import { gh, GhError, ghJson } from './run'
import { list } from './shape'
import { Issue, IssueDetail, PullDetail, PullRequest, Run } from './types'

export { available, gh, GhError } from './run'
export { accounts, type GhAccount, signInWithToken, signOut } from './accounts'
export { CreateError, createPr, type Created, type NewPr } from './create'
export { CommentGroup, commentsPrompt, reviewComments, type ReviewComment } from './comments'
export { Check, Issue, IssueDetail, PullDetail, PullRequest, Run, type Author, type CheckState, type Comment, type Label, type Review } from './types'

/** Unix seconds of a GitHub timestamp (`2026-12-09T10:04:05Z`). */
export function parseTime(text: string): number | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/.test(text)) return null
  const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(text) ? text : `${text}Z`)
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
}

/** Issues, newest first. */
export const issues = async (root: string, state: 'open' | 'closed' | 'all' = 'open'): Promise<Issue[]> =>
  list(Issue.from)(await ghJson(root, ['issue', 'list', '--state', state, '--limit', '50', '--json', 'number,title,body,state,url,labels,author,updatedAt']))

/** Pull requests, newest first. */
export const pullRequests = async (root: string, state: 'open' | 'closed' | 'merged' | 'all' = 'open'): Promise<PullRequest[]> =>
  list(PullRequest.from)(
    await ghJson(root, ['pr', 'list', '--state', state, '--limit', '50', '--json', 'number,title,state,url,headRefName,baseRefName,isDraft,reviewDecision,author,updatedAt'])
  )

/** CI runs, newest first. */
export const runs = async (root: string): Promise<Run[]> =>
  list(Run.from)(
    await ghJson(root, ['run', 'list', '--limit', '30', '--json', 'databaseId,displayTitle,workflowName,headBranch,event,status,conclusion,url,createdAt'])
  )

/** What a list came to: its rows, or why there are none. */
export type Result<T> = { ok: true; value: T } | { ok: false; error: GhError }

const settle = <T>(asked: Promise<T>): Promise<Result<T>> =>
  asked.then(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error: GhError.classify(error) })
  )

export interface Overview {
  pulls: Result<PullRequest[]>
  issues: Result<Issue[]>
  runs: Result<Run[]>
}

/** Pull requests, issues and CI runs, each list on its own: a repository with issues turned off still shows its pull requests. */
export async function overview(root: string): Promise<Overview> {
  const [pulls, open, ci] = await Promise.all([settle(pullRequests(root)), settle(issues(root)), settle(runs(root))])
  return { pulls, issues: open, runs: ci }
}

export const issue = async (root: string, number: number): Promise<IssueDetail> =>
  IssueDetail.from(await ghJson(root, ['issue', 'view', String(number), '--json', 'number,title,body,state,url,labels,author,createdAt,comments']))

const DETAIL_FIELDS =
  'number,title,body,state,url,headRefName,headRefOid,baseRefName,isDraft,reviewDecision,mergeable,author,additions,deletions,changedFiles,createdAt,statusCheckRollup'

export const pullRequest = async (root: string, number: number): Promise<PullDetail> =>
  PullDetail.from(await ghJson(root, ['pr', 'view', String(number), '--json', `${DETAIL_FIELDS},reviews,comments`]))

/** The pull request whose head is `branch`, or that has this number, if there is one (open, merged or closed). Its comments come with `reviewComments`. */
export async function prForBranch(cwd: string, branch: string): Promise<PullDetail | null> {
  try {
    return PullDetail.from(await ghJson(cwd, ['pr', 'view', branch, '--json', DETAIL_FIELDS]))
  } catch (error) {
    if (error instanceof GhError && /no pull requests found|no open pull requests|could not find pull request/i.test(error.value)) return null
    throw error
  }
}

/** Enough for the lines shown of the longest log. */
const LOG_BYTES = 512 * 1024
const LOG_LINES = 200

/** After the last error a job only cleans up; so many lines more still belong to the error. */
const AFTER_ERROR = 5
/** Before every line stand its job, its step (`UNKNOWN STEP` for most) and when it was written. */
const LINE = /^([^\t]*)\t([^\t]*)\t\ufeff?(?:\d{4}-\d\d-\d\dT[\d:.]+Z ?)?(.*)$/

/** The last lines of what a `gh run view … --log` prints, as the job wrote them: what stands before each is said once, where it changes. */
export async function logTail(cwd: string, args: string[]): Promise<string> {
  const lines = stripVTControlCharacters(await gh(cwd, args, { tail: LOG_BYTES })).split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const error = lines.findLastIndex((line) => line.includes('##[error]'))
  const end = error < 0 ? lines.length : error + 1 + AFTER_ERROR
  let of = ''
  const shown = lines.slice(Math.max(0, end - LOG_LINES), end).flatMap((line) => {
    const [, job, step, text] = LINE.exec(line) ?? []
    if (text === undefined) return [line]
    if (text === '##[endgroup]') return []
    const head = step === 'UNKNOWN STEP' ? job! : `${job} › ${step}`
    const words = text.replace(/^(?:##)?\[(?:group|command|section)\]/, '').replace(/^##\[(error|warning|notice)\]/, '$1: ')
    return head === of ? [words] : [`── ${(of = head)}`, words]
  })
  return shown.join('\n')
}

/** The last lines of a run's failed steps, to hand to an agent. */
export const failedLog = (root: string, runId: number): Promise<string> => logTail(root, ['run', 'view', String(runId), '--log-failed'])
