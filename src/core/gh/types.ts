import { bool, list, num, shape, str } from './shape'

const label = shape({ name: str })
const author = shape({ login: str })
const comment = shape({ author, body: str, created_at: str })

const issue = shape({ number: num, title: str, body: str, state: str, url: str, labels: list(label), author, updated_at: str })

const issueDetail = shape({ number: num, title: str, body: str, state: str, url: str, labels: list(label), author, created_at: str, comments: list(comment) })

const pullRequest = shape({
  number: num,
  title: str,
  state: str,
  url: str,
  head_ref_name: str,
  base_ref_name: str,
  is_draft: bool,
  review_decision: str,
  author,
  updated_at: str
})

/** `state`: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`, `PENDING`. */
const review = shape({ author, state: str, body: str, submitted_at: str })

/**
 * One status check. A check run (a CI job) has `name`, `status` (`QUEUED`, `IN_PROGRESS`, `COMPLETED`), `conclusion` and
 * `details_url`; a commit status has `context`, `state` and `target_url`.
 */
const check = shape({ name: str, context: str, workflow_name: str, status: str, conclusion: str, state: str, details_url: str, target_url: str })

const pullDetail = shape({
  number: num,
  title: str,
  body: str,
  state: str,
  url: str,
  head_ref_name: str,
  /** Its last commit. */
  head_ref_oid: str,
  base_ref_name: str,
  is_draft: bool,
  review_decision: str,
  mergeable: str,
  author,
  additions: num,
  deletions: num,
  changed_files: num,
  created_at: str,
  status_check_rollup: list(check),
  reviews: list(review),
  comments: list(comment)
})

const run = shape({ database_id: num, display_title: str, workflow_name: str, head_branch: str, event: str, status: str, conclusion: str, url: str, created_at: str })

export type Label = ReturnType<typeof label>
export type Author = ReturnType<typeof author>
export type Comment = ReturnType<typeof comment>
export type Issue = ReturnType<typeof issue>
export type IssueDetail = ReturnType<typeof issueDetail>
export type PullRequest = ReturnType<typeof pullRequest>
export type Review = ReturnType<typeof review>
export type Check = ReturnType<typeof check>
export type PullDetail = ReturnType<typeof pullDetail>
export type Run = ReturnType<typeof run>
export type CheckState = 'pending' | 'passed' | 'failed' | 'skipped'

/** The brief for a task started from an issue. */
function issuePrompt(of: Issue | IssueDetail, comments: Comment[]): string {
  const said = comments.filter((c) => c.body.trim()).map((c) => `\n\n---\n${c.author.login} commented:\n${c.body.trim()}`)
  return `GitHub issue #${of.number}: ${of.title}\n${of.url}\n\n${of.body.trim()}${said.join('')}`
}

export const Issue = { from: issue, taskPrompt: (of: Issue): string => issuePrompt(of, []) }
export const IssueDetail = { from: issueDetail, taskPrompt: (of: IssueDetail): string => issuePrompt(of, of.comments) }
export const PullRequest = { from: pullRequest }

const OUTCOMES: Record<string, CheckState> = {
  SUCCESS: 'passed',
  FAILURE: 'failed',
  ERROR: 'failed',
  TIMED_OUT: 'failed',
  CANCELLED: 'failed',
  ACTION_REQUIRED: 'failed',
  STARTUP_FAILURE: 'failed',
  SKIPPED: 'skipped',
  NEUTRAL: 'skipped',
  STALE: 'skipped'
}

export const Check = {
  label(of: Check): string {
    const name = of.name || of.context
    return !of.workflow_name || of.workflow_name === name ? name : `${of.workflow_name} / ${name}`
  },
  url: (of: Check): string => of.details_url || of.target_url,
  outcome: (of: Check): CheckState => OUTCOMES[(of.conclusion || of.state).toUpperCase()] ?? 'pending',
  /** It failed for a reason that is in the code or its workflow: nobody cancelled it, and it waits for nobody. */
  isBroken: (of: Check): boolean => Check.outcome(of) === 'failed' && !['CANCELLED', 'ACTION_REQUIRED'].includes(of.conclusion.toUpperCase())
}

export const PullDetail = {
  from: pullDetail,

  /** How many checks passed, failed and are pending. */
  checkCounts(of: PullDetail): [number, number, number] {
    const count = { passed: 0, failed: 0, pending: 0, skipped: 0 }
    for (const c of of.status_check_rollup) count[Check.outcome(c)]++
    return [count.passed, count.failed, count.pending]
  },

  /** Each reviewer's verdict: their latest review, where a plain comment does not replace an approval or a change request. */
  latestReviews(of: PullDetail): Review[] {
    const latest = new Map<string, Review>()
    for (const r of of.reviews) {
      const before = latest.get(r.author.login)
      if (!before || r.state !== 'COMMENTED' || before.state === 'COMMENTED') latest.set(r.author.login, r)
    }
    return [...latest.values()]
  }
}

/** The most of a failing log an agent is given. */
const PROMPT_LOG = 12_000

const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'startup_failure'])

export const Run = {
  from: run,
  failed: (of: Run): boolean => FAILED.has(of.conclusion),
  finished: (of: Run): boolean => of.status === 'completed',

  /** The brief for an agent asked to fix this run. The end of the log is what says why it failed. */
  fixPrompt(of: Run, log: string): string {
    const text = log.trim()
    const tail = text.length > PROMPT_LOG ? `…${text.slice(-PROMPT_LOG)}` : text
    return (
      `CI run "${of.display_title}" (${of.workflow_name}) failed on branch \`${of.head_branch}\`: ${of.url}\n` +
      `Find the cause and fix it.\n\n${tail ? `Failing log (last lines):\n\`\`\`\n${tail}\n\`\`\`` : 'There is no failing log: the run may not have started a job. Look at the workflow file and at the page of the run.'}`
    )
  }
}
