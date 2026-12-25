import * as gh from '../../core/gh'
import * as actions from '../../core/gh_actions'
import { parseDiff } from '../../core/git/diff'
import * as projects from '../../core/integrations/gh_projects'
import { workspaceSlug } from '../../core/integrations'
import { cancelRun, rerun, resolveThread, runDetail, submitReview } from '../../core/review/github'
import type { Broken, Standing } from '../../core/pull_follow'
import { fixChecksPrompt } from '../../core/sc_ai'
import { issueCommand, renderIssueCommand } from '../../core/work_items'
import type { Board, BoardName, CheckRow, IssueRow, Job, Layer, ListState, Outcome, PullFile, PullRow, PullState, RunRow, Talk, Verdict } from '../../shared/forge'
import type { ForgeSource, IssueSource, PullSource, RunSource } from './forge'
import { briefOf } from './pulls'

const ID = 'github:'

const OUTCOMES: Record<gh.CheckState, Outcome> = { passed: 'passed', failed: 'failed', pending: 'running', skipped: 'skipped' }
const outcomeOf = (conclusion: string, state = ''): Outcome =>
  OUTCOMES[gh.Check.outcome({ name: '', context: '', workflow_name: '', status: '', conclusion, state, details_url: '', target_url: '' })]
const VERDICTS: Record<string, Verdict> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'needed' }
const verdictOf = (word: string): Verdict => VERDICTS[word] ?? null
const stateOf = (state: string, draft: boolean): PullState => {
  const word = state.toLowerCase()
  return word === 'merged' || word === 'closed' ? word : draft ? 'draft' : 'open'
}

const rowOf = (pull: gh.PullRequest | gh.PullDetail): PullRow => ({
  id: `${ID}${pull.number}`, number: pull.number, name: `#${pull.number}`, title: pull.title, state: stateOf(pull.state, pull.is_draft), author: pull.author.login, branch: pull.head_ref_name,
  into: pull.base_ref_name, verdict: verdictOf(pull.review_decision), updated: gh.parseTime('updated_at' in pull ? pull.updated_at : pull.created_at), url: pull.url
})
const issueRow = (issue: gh.Issue | gh.IssueDetail): IssueRow => ({
  id: `${ID}${issue.number}`, name: `#${issue.number}`, title: issue.title, open: issue.state.toUpperCase() === 'OPEN', labels: issue.labels.map(({ name }) => name),
  status: '', priority: '', assignee: '', author: issue.author.login, updated: gh.parseTime('updated_at' in issue ? issue.updated_at : issue.created_at), url: issue.url
})
const runRow = (run: gh.Run): RunRow => ({
  id: `${ID}${run.database_id}`, title: run.display_title, workflow: run.workflow_name, branch: run.head_branch, event: run.event, state: outcomeOf(run.conclusion), time: gh.parseTime(run.created_at), url: run.url
})
const checkRow = (check: gh.Check): CheckRow => {
  const url = gh.Check.url(check)
  const job = actions.jobId(url)
  return { name: gh.Check.label(check), state: OUTCOMES[gh.Check.outcome(check)], url, job: job === null ? null : `${ID}${job}` }
}

/** What the timeline tells of; comments and reviews among it come with their own text. */
function eventsOf(items: readonly actions.TimelineItem[]): Talk[] {
  return items.flatMap(({ event, actor, created_at, detail, comment_id }, i): Talk[] => {
    const time = gh.parseTime(created_at)
    if (event === 'commented') return [{ kind: 'said', id: `c${comment_id ?? i}`, author: actor, body: detail, time, url: null, react: comment_id }]
    return event === 'reviewed' ? [] : [{ kind: 'event', id: `e${i}`, event, actor, detail, time }]
  })
}
const saidOf = (comments: readonly gh.Comment[]): Talk[] =>
  comments.map(({ author, body, created_at }, i) => ({ kind: 'said', id: `c${i}`, author: author.login, body, time: gh.parseTime(created_at), url: null, react: null }))
const threadsOf = (groups: readonly gh.CommentGroup[]): Talk[] =>
  groups.flatMap((group): Talk[] => group.kind !== 'thread' ? [] : [{
    kind: 'thread', id: group.thread_id, path: group.root.path ?? '', line: group.root.line, resolved: group.resolved, outdated: group.root.is_outdated, time: gh.parseTime(group.root.created_at),
    said: [group.root, ...group.replies].map(({ author, body, created_at }) => ({ author, body, time: gh.parseTime(created_at) }))
  }])
const reviewsOf = (reviews: readonly gh.Review[]): Talk[] =>
  reviews.flatMap(({ author, state, body, submitted_at }, i): Talk[] => {
    const verdict = verdictOf(state)
    return verdict || body.trim() ? [{ kind: 'review', id: `r${i}`, author: author.login, body, verdict, time: gh.parseTime(submitted_at) }] : []
  })
const inOrder = (...talk: Talk[][]): Talk[] => talk.flat().sort((a, b) => (a.time ?? 0) - (b.time ?? 0))

const layersOf = (stack: actions.Stack | null): Layer[] | null =>
  stack && stack.layers.map(({ number, title, state, is_draft, checks }) => ({ id: `${ID}${number}`, number, title, state: stateOf(state, is_draft), checks: checks ? outcomeOf('', checks) : null }))

const CODES: Record<string, PullFile['code']> = { ADDED: 'A', COPIED: 'A', DELETED: 'D', REMOVED: 'D', RENAMED: 'R' }
const seconds = (from: string, to: string): number | null => {
  const start = gh.parseTime(from)
  return start === null ? null : Math.max(0, (gh.parseTime(to) ?? Date.now() / 1000) - start)
}

/** A pull request's patch, kept while its files are looked at one by one. */
const patches = new Map<string, Promise<string>>()
const PATCHES = 4
function patchOf(root: string, number: number): Promise<string> {
  const key = `${root}\0${number}`
  const known = patches.get(key)
  if (known) return known
  const asked = actions.prDiff(root, number)
  patches.set(key, asked)
  asked.catch(() => patches.delete(key))
  if (patches.size > PATCHES) patches.delete(patches.keys().next().value!)
  return asked
}
const nodes = new Map<string, string>()

/** What a task for an issue starts with: the repository's own words for it, when it has some, else the issue itself. */
export function issueText(cwd: string, url: string, number: number, usual: string): string {
  const command = issueCommand(cwd)
  return command === null ? usual : renderIssueCommand(command, url, number)
}

const FILTERS = ['open', 'closed'] as const

/** The latest pull requests that are over: merged ones and others. */
const over = async (root: string): Promise<gh.PullRequest[]> => (await Promise.all([gh.pullRequests(root, 'merged'), gh.pullRequests(root, 'closed')])).flat()

const pullsOf = (root: string): PullSource => ({
  list: async (state) => (await (state === 'open' ? gh.pullRequests(root) : over(root))).map(rowOf).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)),
  async get(id) {
    const number = Number(id)
    const [pull, groups, happened, stack] = await Promise.all([
      gh.pullRequest(root, number), gh.reviewComments(root, number).catch(() => []), actions.timeline(root, number).catch(() => null), actions.stack(root, number).catch(() => null)
    ])
    patches.delete(`${root}\0${number}`)
    return {
      ...rowOf(pull), body: pull.body, created: gh.parseTime(pull.created_at), conflicts: pull.mergeable === 'CONFLICTING', added: pull.additions, removed: pull.deletions, files: pull.changed_files,
      checks: pull.status_check_rollup.map(checkRow), reviews: gh.PullDetail.latestReviews(pull).map(({ author, state }) => ({ author: author.login, verdict: verdictOf(state) })),
      talk: inOrder(happened ? eventsOf(happened) : saidOf(pull.comments), reviewsOf(pull.reviews), threadsOf(groups)), layers: layersOf(stack), warning: null
    }
  },
  comment: (id, body) => actions.commentPr(root, Number(id), body),
  async brief(id) {
    const { number, title, body, url, head_ref_name } = await gh.pullRequest(root, Number(id))
    return { title, text: `GitHub pull request #${number}: ${title}\n${url}\nBranch: ${head_ref_name}\n\n${body.trim()}`.trim(), url }
  },
  merge: true,
  setOpen: (id, open) => (open ? actions.reopenPr : actions.closePr)(root, Number(id)),
  async files(id) {
    const [node, files] = await actions.prFiles(root, Number(id))
    nodes.set(`${root}\0${id}`, node)
    return files.map(({ path, additions, deletions, change, viewed }) => ({ path, added: additions, removed: deletions, code: CODES[change] ?? 'M', viewed }))
  },
  fileDiff: async (id, path) => parseDiff(actions.filePatch(await patchOf(root, Number(id)), path)),
  async setViewed(id, path, viewed) {
    const key = `${root}\0${id}`
    const node = nodes.get(key) ?? (await actions.prFiles(root, Number(id)))[0]
    nodes.set(key, node)
    await actions.setViewed(root, node, path, viewed)
  },
  review: (id, verb, body) => submitReview(root, Number(id), verb, body),
  reply: (thread, body) => actions.replyToThread(root, thread, body),
  resolve: (thread, resolved) => resolveThread(root, thread, resolved),
  react: (comment, content) => actions.react(root, comment, content),
  async stack(id, below) {
    await actions.registerStack(root, Number(below), Number(id))
  },
  async mergeStack(id) {
    const pull = await gh.pullRequest(root, Number(id))
    const { methods, merge_queue: queue } = await actions.mergeOptions(root, pull.number, pull.base_ref_name)
    await actions.mergeStack(root, pull.number, methods[0] ?? 'merge', queue)
    return queue
  },
  async commentsBrief(id, thread) {
    const [pull, groups] = await Promise.all([gh.pullRequest(root, Number(id)), gh.reviewComments(root, Number(id))])
    const open = groups.filter((group) => (thread === null ? !gh.CommentGroup.resolved(group) : gh.CommentGroup.key(group) === thread))
    return { title: pull.title, branch: pull.head_ref_name, prompt: (checkout) => gh.commentsPrompt(pull.number, pull.title, pull.url, open, checkout) }
  },
  async checksBrief(id) {
    const pull = await gh.pullRequest(root, Number(id))
    const named = pull.status_check_rollup.filter((check) => gh.Check.outcome(check) === 'failed').map(nameOf)
    const logs = await logsOf(root, named)
    return { title: pull.title, branch: pull.head_ref_name, prompt: (checkout) => fixChecksPrompt(pull.number, pull.title, pull.url, checkout, named, logs) }
  },
  async standing(id): Promise<Standing> {
    const [pull, comments] = await Promise.all([gh.prForBranch(root, id), gh.reviewComments(root, Number(id))])
    if (!pull) throw new gh.GhError('other', `no pull request #${id}`)
    const { number, title, url, head_ref_name, head_ref_oid, status_check_rollup: checks } = pull
    const [passed, failed, running] = gh.PullDetail.checkCounts(pull)
    return {
      number, title, url, branch: head_ref_name, head: head_ref_oid, comments, broken: checks.filter(gh.Check.isBroken).map(nameOf), running: running > 0,
      state: briefOf(pull).state, passed: passed > 0 && failed + running === 0
    }
  },
  logs: (broken) => logsOf(root, broken)
})

const nameOf = (check: gh.Check): Broken => [gh.Check.label(check), gh.Check.url(check)]

/** Failed checks whose logs an agent gets. */
export const LOGS = 3

const logsOf = async (root: string, failed: readonly Broken[]): Promise<string> =>
  (await Promise.all(failed.slice(0, LOGS).map(([, url]) => logOf(root, url)))).filter(Boolean).join('\n\n')

/** The end of a failed job's log; empty where it cannot be had: the agent then looks itself. */
async function logOf(root: string, url: string): Promise<string> {
  const job = actions.jobId(url)
  if (job !== null) return actions.jobLog(root, job).catch(() => '')
  const run = /\/actions\/runs\/(\d+)/.exec(url)?.[1]
  return run ? gh.failedLog(root, Number(run)).catch(() => '') : ''
}

const issuesOf = (root: string): IssueSource => ({
  async list({ filter }) {
    const state: ListState = filter === 'closed' ? 'closed' : 'open'
    return { rows: (await gh.issues(root, state)).map(issueRow), more: false, note: null, filters: FILTERS, can: [] }
  },
  async get(id) {
    const [issue, happened] = await Promise.all([gh.issue(root, Number(id)), actions.timeline(root, Number(id)).catch(() => null)])
    const name = workspaceSlug(issue.title)
    return {
      ...issueRow(issue), body: issue.body, created: gh.parseTime(issue.created_at), talk: inOrder(happened ? eventsOf(happened) : saidOf(issue.comments)),
      type: '', group: '', states: [], assignees: [], priorities: [], now: { state: null, assignee: null, priority: null }, work: { name, branch: name }, warning: null
    }
  },
  comment: (id, body) => actions.commentIssue(root, Number(id), body),
  async brief(id) {
    const issue = await gh.issue(root, Number(id))
    return { title: issue.title, text: issueText(root, issue.url, issue.number, gh.IssueDetail.taskPrompt(issue)), url: issue.url }
  },
  setOpen: (id, open) => (open ? actions.reopenIssue : actions.closeIssue)(root, Number(id)),
  edit: (id, title, body) => actions.editIssue(root, Number(id), title, body)
})

/** The jobs that were seen to have passed: their logs need not be asked for a failure first. */
const passed = new Set<string>()

const runsOf = (root: string): RunSource => ({
  list: async () => (await gh.runs(root)).map(runRow),
  async get(id) {
    const run = await runDetail(root, Number(id))
    const jobs = run.jobs.map((job): Job => ({
      id: `${ID}${job.database_id}`, name: job.name, state: outcomeOf(job.conclusion), seconds: seconds(job.started_at, job.completed_at),
      steps: job.steps.map(({ name, conclusion }) => ({ name, state: outcomeOf(conclusion) })), link: null
    }))
    for (const { database_id, conclusion } of run.jobs) if (conclusion === 'success') passed.add(String(database_id))
    return { ...runRow(run), jobs }
  },
  log: (job) => actions.jobLog(root, Number(job), passed.has(job)),
  rerun: (id, failedOnly) => rerun(root, Number(id), failedOnly),
  cancel: (id) => cancelRun(root, Number(id)),
  async brief(id) {
    const run = await runDetail(root, Number(id))
    const log = await gh.failedLog(root, run.database_id).catch(() => '')
    return { title: run.display_title, branch: run.head_branch, prompt: () => gh.Run.fixPrompt(run, log) }
  }
})

/** GitHub, through the `gh` command. */
export const github = (root: string): ForgeSource => ({ pulls: pullsOf(root), issues: issuesOf(root), runs: runsOf(root) })

/** The project boards of the repository and of whoever is signed in. */
export const boardNames = async (root: string): Promise<BoardName[]> => (await projects.projects(root)).map(({ id, title, owner, closed }) => ({ id, title, owner, closed }))

export async function board(root: string, id: string): Promise<Board> {
  const { project, field, cards, more } = await projects.board(root, id)
  return {
    id: project.id, url: project.url, columns: (field?.options ?? []).map(({ id: option, name }) => ({ id: option, name })), field: field?.id ?? null, more,
    cards: cards.flatMap((card) => (card.kind === 'other' ? [] : [{ id: card.id, kind: card.kind, title: card.title, number: card.number, url: card.url, repo: card.repo, state: stateOf(card.state, card.draft_pr), status: card.status }]))
  }
}
