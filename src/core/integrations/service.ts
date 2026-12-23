import type { Provider } from './connections'
import { issueWorkspaceName, workspaceSlug } from './names'

/** Something to choose from: a state, a person, a priority, a team. */
export interface Choice {
  id: string
  name: string
}

/** How far along something is, whatever the service calls the state. */
export type Phase = 'open' | 'started' | 'done'

export interface Issue {
  provider: Provider
  /** What the calls here take. */
  id: string
  /** What people call it: `ENG-123`, `#7`. */
  identifier: string
  title: string
  url: string
  state: Choice & { phase: Phase }
  priority: Choice | null
  assignee: Choice | null
  author: string
  labels: string[]
  /** The team (Linear) or project (Jira) it belongs to; `key` starts its identifiers. */
  group: Group | null
  /** The Linear project it is part of. */
  project: string
  /** Jira's issue type (`Bug`). */
  type: string
  /** The branch name the service suggests, or empty. */
  branch: string
  updated: string
}

export interface Note {
  author: string
  body: string
  created: string
}

export interface IssueDetail {
  issue: Issue
  body: string
  /** Oldest first. */
  notes: Note[]
  /** What `update` can set; empty where the service or the account cannot. For Jira a state is a step of its workflow. */
  states: Choice[]
  assignees: Choice[]
  priorities: Choice[]
  /** A part that could not be read, and why. */
  warning: string | null
}

export interface IssuePage {
  issues: Issue[]
  /** Pass it as `after` for the next page; null on the last. */
  next: string | null
}

export interface Group extends Choice {
  key: string
}

export const Group = {
  /** The group named by its id, key or name. */
  find(groups: readonly Group[], text: string): Group | null {
    const wanted = text.trim().toLowerCase()
    return groups.find((g) => [g.id, g.key, g.name].some((v) => v.toLowerCase() === wanted)) ?? null
  }
}

/** For `assignee`: whoever the credential belongs to. */
export const ME = '@me'

/** What to change; what is missing stays. */
export interface IssueChange {
  state?: string
  /** An id, `ME`, or null for nobody. */
  assignee?: string | null
  priority?: string
}

export interface NewIssue {
  /** The id of a team, the key of a project. */
  group: string
  title: string
  body?: string
  type?: string
  priority?: string
}

/** The issues of a service. A method that is missing is something it does not offer. */
export interface Issues {
  /** The lists there are; the first is the default. */
  readonly filters: readonly string[]
  list(filter: string, options?: { group?: string | null; limit?: number; after?: string | null }): Promise<IssuePage>
  get(id: string): Promise<IssueDetail>
  comment(id: string, text: string): Promise<void>
  /** Text, an identifier or the service's own query language. `note`: why that query was read as text. */
  search?(text: string, limit?: number): Promise<{ issues: Issue[]; note: string | null }>
  update?(id: string, change: IssueChange): Promise<void>
  /** Where new issues can go. */
  groups?(): Promise<Group[]>
  /** What issues of a group can be set to. */
  choices?(group: string): Promise<{ states: Issue['state'][]; assignees: Choice[] }>
  /** The types of issue a group takes. */
  types?(group: string): Promise<string[]>
  /** The identifier and address of the new issue. */
  create?(issue: NewIssue): Promise<{ identifier: string; url: string }>
}

export type ReviewState = 'open' | 'draft' | 'merged' | 'closed'

/** A pull or merge request. */
export interface Review {
  number: number
  title: string
  state: ReviewState
  author: string
  source: string
  target: string
  url: string
  updated: string
}

export type CheckState = 'pass' | 'fail' | 'pending' | 'skipped'

/** A build status, or a job of a pipeline. */
export interface Check {
  /** The job's id for `Pipelines.log`; 0 for a status without a job here. */
  id: number
  name: string
  stage: string
  state: CheckState
  url: string
  /** A GitLab job that stands for another pipeline: it has no log. */
  bridge: boolean
}

export interface ReviewDetail {
  review: Review
  body: string
  checks: Check[]
  /** Oldest first. */
  notes: Note[]
  /** A part that could not be read, and why. */
  warning: string | null
}

export interface Reviews {
  /** The open ones, last changed first. */
  list(): Promise<Review[]>
  get(number: number): Promise<ReviewDetail>
  comment(number: number, text: string): Promise<void>
  markReady?(number: number): Promise<void>
  setOpen?(number: number, open: boolean): Promise<void>
}

export interface Pipeline {
  id: number
  status: string
  state: CheckState
  reference: string
  sha: string
  source: string
  url: string
  updated: string
}

export interface Pipelines {
  /** The latest ones, newest first. */
  list(): Promise<Pipeline[]>
  jobs(pipeline: number): Promise<Check[]>
  /** The end of a job's log. */
  log(job: number): Promise<string>
}

/** One connected tracker or forge; a part it does not have is null. */
export interface Service {
  readonly issues: Issues | null
  readonly reviews: Reviews | null
  readonly pipelines: Pipelines | null
}

export const Issue = {
  /** The name of a worktree for it: `eng-123-fix-login`; issues with only a number go by their title. */
  workspaceName: (issue: Issue): string => (issue.identifier.startsWith('#') ? workspaceSlug(issue.title) : issueWorkspaceName(issue.identifier, issue.title)),
  /** The branch of that worktree: the service's suggestion when it has one. */
  branchName: (issue: Issue): string => issue.branch.trim() || Issue.workspaceName(issue)
}

/** Comments that go into a prompt: the latest ones. */
const PROMPT_NOTES = 20

export const IssueDetail = {
  /** The prompt a task from this issue starts with. */
  taskPrompt({ issue, body, notes }: IssueDetail, label: string): string {
    const parts = [`Work on ${label} issue ${issue.identifier}: ${issue.title}\n${issue.url}\n`]
    if (body.trim()) parts.push(`${body.trim()}\n`)
    if (notes.length) parts.push(`Comments:\n${notes.slice(-PROMPT_NOTES).map((n) => `- ${n.author}: ${n.body.trim()}\n`).join('')}`)
    return parts.join('\n')
  }
}

const CHECKS: Record<string, CheckState> = {
  success: 'pass',
  successful: 'pass',
  succeeded: 'pass',
  passed: 'pass',
  failed: 'fail',
  failure: 'fail',
  error: 'fail',
  stopped: 'fail',
  canceled: 'fail',
  cancelled: 'fail',
  skipped: 'skipped',
  manual: 'skipped',
  notapplicable: 'skipped',
  not_applicable: 'skipped',
  warning: 'skipped'
}

export const Check = {
  /** A check from what every forge gives, with the state in the forge's own word. */
  of: (state: string, check: Partial<Check>): Check => ({ id: 0, name: '', stage: '', url: '', bridge: false, ...check, state: checkState(state) })
}

export const checkState = (word: string): CheckState => CHECKS[word.toLowerCase()] ?? 'pending'

/** Parts of a page that may fail without the rest: each gives its fallback then, and the first reason is the warning. */
export async function parts<T extends readonly unknown[]>(...loads: { [K in keyof T]: [load: Promise<T[K]>, fallback: T[K]] }): Promise<[...T, string | null]> {
  let warning: string | null = null
  const values = await Promise.all(
    loads.map(([load, fallback]) =>
      load.catch((e: unknown) => {
        warning ??= e instanceof Error ? e.message : String(e)
        return fallback
      })
    )
  )
  return [...values, warning] as unknown as [...T, string | null]
}
