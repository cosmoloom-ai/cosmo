import { parseTime } from '../../core/gh'
import * as integrations from '../../core/integrations'
import { type Check, type CheckState, Connection, Issue, IssueDetail, type Issues, type Note, type Pipeline, type Pipelines, Provider, type Review, type Reviews } from '../../core/integrations'
import { RunError, which } from '../../core/process'
import { fixChecksPrompt } from '../../core/sc_ai'
import type { CheckRow, IssueRow, Job, Outcome, PullRow, RunRow, Talk } from '../../shared/forge'
import { text } from '../text'
import type { ForgeSource, IssueSource, PullSource, RunSource } from './forge'
import { github, issueText, LOGS } from './github'
import { isTracker } from './places'

const OUTCOMES: Record<CheckState, Outcome> = { pass: 'passed', fail: 'failed', pending: 'running', skipped: 'skipped' }
/** The issues asked for at once. */
const PAGE = 50
/** The end of a failed run's logs that an agent gets. */
const LOG_ROOM = 12_000

/** How a service is written: what its ids begin with, its name, the folder it is read for, and the mark before a pull request's number. */
interface Writing {
  source: string
  label: string
  cwd: string
  mark: string
}

const said = (notes: readonly Note[]): Talk[] => notes.map(({ author, body, created }, i) => ({ kind: 'said', id: `n${i}`, author, body, time: parseTime(created), url: null, react: null }))
const nameOf = ({ stage, name }: Check): string => (stage ? `${stage} · ${name}` : name)
const failed = ({ state }: Check): boolean => state === 'fail'

/** What `core/integrations` reads of a repository's forge, or of a tracker, as the pages take it. */
export function serviceSource({ issues, reviews, pipelines }: integrations.Service, writing: Writing): ForgeSource {
  return {
    ...(reviews && { pulls: pullsOf(reviews, pipelines, writing) }), ...(issues && { issues: issuesOf(issues, writing) }), ...(pipelines && { runs: runsOf(pipelines, writing) })
  }
}

function pullsOf(reviews: Reviews, pipelines: Pipelines | null, { source, label, mark }: Writing): PullSource {
  const what = `${label} ${source === 'gitlab' ? 'merge' : 'pull'} request`
  const row = ({ number, title, state, author, source: branch, target, url, updated }: Review): PullRow => ({
    id: `${source}:${number}`, number, name: `${mark}${number}`, title, state, author, branch, into: target, verdict: null, updated: parseTime(updated), url
  })
  const check = (one: Check): CheckRow => ({ name: nameOf(one), state: OUTCOMES[one.state], url: one.url, job: pipelines && one.id > 0 && !one.bridge ? `${source}:${one.id}` : null })
  const { markReady, setOpen } = reviews
  return {
    list: async (state) => (state === 'open' ? (await reviews.list()).map(row) : []),
    async get(id) {
      const { review, body, checks, notes, warning } = await reviews.get(Number(id))
      return { ...row(review), body, created: null, conflicts: false, added: 0, removed: 0, files: 0, checks: checks.map(check), reviews: [], talk: said(notes), layers: null, warning }
    },
    comment: (id, body) => reviews.comment(Number(id), body),
    async brief(id) {
      const { review, body } = await reviews.get(Number(id))
      return { title: review.title, text: `${what} ${mark}${review.number}: ${review.title}\n${review.url}\nBranch: ${review.source}\n\n${body.trim()}`.trim(), url: review.url }
    },
    ...(markReady && { markReady: (id: string) => markReady.call(reviews, Number(id)) }),
    ...(setOpen && { setOpen: (id: string, open: boolean) => setOpen.call(reviews, Number(id), open) }),
    async checksBrief(id) {
      const { review, checks } = await reviews.get(Number(id))
      const broken = checks.filter(failed)
      const logs = await logsOf(pipelines, broken)
      return { title: review.title, branch: review.source, prompt: (checkout) => fixChecksPrompt(review.number, review.title, review.url, checkout, broken.map((one) => [nameOf(one), one.url]), logs) }
    }
  }
}

/** The ends of the logs of the first failed jobs; one that cannot be had is left out. */
async function logsOf(pipelines: Pipelines | null, broken: readonly Check[]): Promise<string> {
  if (!pipelines) return ''
  const logs = await Promise.all(broken.filter(({ id, bridge }) => id > 0 && !bridge).slice(0, LOGS).map((job) => pipelines.log(job.id).then((log) => `${nameOf(job)}\n${log}`, () => '')))
  return logs.filter(Boolean).join('\n\n')
}

function issuesOf(issues: Issues, { source, label, cwd }: Writing): IssueSource {
  const isForge = !isTracker(source)
  const row = ({ id, identifier, title, state, labels, priority, assignee, author, updated, url }: Issue): IssueRow => ({
    id: `${source}:${id}`, name: identifier, title, open: state.phase !== 'done', status: isForge ? '' : state.name, priority: priority?.name ?? '', assignee: assignee?.name ?? '', labels, author, updated: parseTime(updated), url
  })
  const { filters, search, update, groups, types, create } = issues
  const can = [...(search ? ['search' as const] : []), ...(groups ? ['groups' as const] : []), ...(create ? ['create' as const] : [])]
  return {
    async list({ filter, group, search: words, limit }) {
      if (words && search) {
        const { issues: found, note } = await search.call(issues, words, limit)
        return { rows: found.map(row), more: false, note, filters, can }
      }
      const rows: IssueRow[] = []
      let after: string | null = null
      do {
        const page: integrations.IssuePage = await issues.list(filter || filters[0]!, { group, limit: PAGE, after })
        rows.push(...page.issues.map(row))
        after = page.next
      } while (after !== null && rows.length < limit)
      return { rows, more: after !== null, note: null, filters, can }
    },
    async get(id) {
      const { issue, body, notes, states, assignees, priorities, warning } = await issues.get(id)
      return {
        ...row(issue), body, created: null, talk: said(notes), type: issue.type, group: issue.project || (issue.group?.name ?? ''), states, assignees, priorities,
        now: { state: issue.state.id || null, assignee: issue.assignee?.id ?? null, priority: issue.priority?.id ?? null }, work: { name: Issue.workspaceName(issue), branch: Issue.branchName(issue) }, warning
      }
    },
    comment: (id, body) => issues.comment(id, body),
    async brief(id) {
      const detail = await issues.get(id)
      const { title, url } = detail.issue
      const usual = IssueDetail.taskPrompt(detail, label)
      return { title, text: isForge ? issueText(cwd, url, Number(id), usual) : usual, url }
    },
    ...(update && { update: (id: string, change: integrations.IssueChange) => update.call(issues, id, change) }),
    ...(groups && { groups: () => groups.call(issues) }),
    ...(types && { types: (group: string) => types.call(issues, group) }),
    ...(create && {
      create: async ({ type, ...issue }) => {
        const { identifier } = await create.call(issues, { ...issue, ...(type !== null && { type }) })
        return { id: `${source}:${identifier}`, name: identifier }
      }
    })
  }
}

function runsOf(pipelines: Pipelines, { source }: Writing): RunSource {
  const row = ({ id, reference, sha, source: event, state, updated, url }: Pipeline): RunRow => ({
    id: `${source}:${id}`, title: text('int.pipeline', { n: id }), workflow: sha.slice(0, 8), branch: reference, event, state: OUTCOMES[state], time: parseTime(updated), url
  })
  const find = async (id: string): Promise<Pipeline> => {
    const found = (await pipelines.list()).find((one) => one.id === Number(id))
    if (!found) throw new integrations.IntegrationError('not_found')
    return found
  }
  return {
    list: async () => (await pipelines.list()).map(row),
    async get(id) {
      const [run, jobs] = await Promise.all([find(id), pipelines.jobs(Number(id))])
      return { ...row(run), jobs: jobs.map((job): Job => ({ id: `${source}:${job.id}`, name: nameOf(job), state: OUTCOMES[job.state], seconds: null, steps: [], link: job.bridge ? job.url : null })) }
    },
    log: (job) => pipelines.log(Number(job)),
    async brief(id) {
      const [run, jobs] = await Promise.all([find(id), pipelines.jobs(Number(id))])
      const broken = jobs.filter(failed)
      const logs = (await logsOf(pipelines, broken)).slice(-LOG_ROOM)
      const prompt = `CI pipeline #${run.id} failed on branch \`${run.reference}\`: ${run.url}\nFailed jobs: ${broken.map(nameOf).join(', ')}\nFind the cause and fix it.\n\nFailing log (last lines):\n\`\`\`\n${logs}\n\`\`\``
      return { title: text('int.pipeline', { n: run.id }), branch: run.reference, prompt: () => prompt }
    }
  }
}

/** The source of that name for the repository `cwd`: GitHub, another forge the repository is on, or a tracker. Nobody signed in: `not_connected`. */
export async function openSource(cwd: string, source: string): Promise<ForgeSource> {
  if (source === 'github') {
    // `gh` finds the repository with git, so that comes first of what is missing.
    if (!which('git')) throw new RunError('not_started', 'could not start git')
    return github(cwd)
  }
  if (isTracker(source)) {
    const conn = integrations.connections().find((one) => Connection.slot(one) === source)
    const service = await integrations.open(conn)
    return serviceSource(service, { source, label: Provider.label(conn!.provider), cwd, mark: '#' })
  }
  const repo = await integrations.detect(cwd)
  if (repo?.forge !== source) throw new Error(text('forge.unknown', { id: source }))
  return serviceSource(await integrations.openRepo(repo, cwd), { source, label: integrations.Forge.label(repo.forge), cwd, mark: source === 'gitlab' ? '!' : '#' })
}
