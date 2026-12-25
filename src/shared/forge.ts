import type { ServiceId } from './integrations'

/**
 * Pull requests, issues and CI runs as the window shows them, whatever service they come from. An id names its source first:
 * `github:12`, `jira:acme.atlassian.net:SHOP-7`.
 */

/** Which ones a list has. */
export type ListState = 'open' | 'closed'

export type PullState = 'open' | 'draft' | 'merged' | 'closed'
export type Verdict = 'approved' | 'changes' | 'needed' | null
export type Outcome = 'passed' | 'failed' | 'running' | 'skipped'

/** What a service has of a repository. */
export type Part = 'pulls' | 'issues' | 'runs'

/** A repository of the project, and the service it is on. */
export interface RepositoryPlace {
  cwd: string
  /** `api`; empty when the project is the repository. */
  repository: string
  service: ServiceId
  /** `GitLab`. */
  name: string
  /** Empty: its remote is no address on the web, or there is none. */
  host: string
  /** `acme/shop`. */
  path: string
  has: readonly Part[]
  /** Pull requests that are over can be listed, too. */
  closed: boolean
}

/** Somewhere issues come from: a repository, its boards, or a tracker. */
export interface IssuePlace {
  /** What the choice is kept by. */
  id: string
  kind: 'list' | 'board'
  /** The source of its ids: `github`, `linear`, `jira:acme.atlassian.net`. */
  source: string
  service: ServiceId
  /** `Jira`; of a board the forge it is on. */
  name: string
  /** Which repository or site. */
  hint: string
  /** A tracker nobody is signed in to is offered, too. */
  connected: boolean
  host: string
  cwd: string
}

export interface ForgePlaces {
  repositories: RepositoryPlace[]
  issues: IssuePlace[]
  /** The one the user chose for this project, by its id. */
  issuesFrom: string
}

export interface PullRow {
  id: string
  number: number
  /** What people call it: `#12`, on GitLab `!12`. */
  name: string
  title: string
  state: PullState
  author: string
  branch: string
  into: string
  verdict: Verdict
  /** Unix seconds. */
  updated: number | null
  url: string
}
export interface IssueRow {
  id: string
  /** What people call it: `#7`, `ENG-7`. */
  name: string
  title: string
  open: boolean
  /** How far it is in the tracker's own words; empty where it is only open or closed. */
  status: string
  priority: string
  assignee: string
  labels: string[]
  author: string
  updated: number | null
  url: string
}
export interface RunRow {
  id: string
  title: string
  workflow: string
  branch: string
  /** What started it: `push`, `pull_request`. */
  event: string
  state: Outcome
  time: number | null
  url: string
}

export interface CheckRow {
  name: string
  state: Outcome
  url: string
  /** Its log can be had. */
  job: string | null
}

export interface Said {
  author: string
  body: string
  time: number | null
}
/** What was said and what happened, oldest first. */
export type Talk =
  | ({ kind: 'said'; id: string; url: string | null; react: number | null } & Said)
  | ({ kind: 'review'; id: string; verdict: Verdict } & Said)
  | { kind: 'thread'; id: string; path: string; line: number | null; resolved: boolean; outdated: boolean; said: Said[]; time: number | null }
  | { kind: 'event'; id: string; event: string; actor: string; detail: string; time: number | null }

/** A pull request among those that stand on top of each other, the lowest first. */
export interface Layer {
  id: string
  number: number
  title: string
  state: PullState
  checks: Outcome | null
}

/** What can be done with a pull request, an issue or a run besides reading it. No service offers all of it. */
export type PullAct = 'files' | 'review' | 'merge' | 'setOpen' | 'markReady' | 'stack' | 'commentsBrief' | 'checksBrief' | 'standing'
export type IssueAct = 'setOpen' | 'edit' | 'update'
export type RunAct = 'rerun' | 'cancel' | 'brief'

export interface PullPage extends PullRow {
  can: readonly PullAct[]
  body: string
  created: number | null
  conflicts: boolean
  /** Lines and files; 0 where the service does not say. */
  added: number
  removed: number
  files: number
  checks: CheckRow[]
  /** The latest word of everybody who looked at it. */
  reviews: { author: string; verdict: Verdict }[]
  talk: Talk[]
  layers: Layer[] | null
  /** The folder its branch is checked out in on this computer. */
  checkout: string | null
  /** A part that could not be read, and why. */
  warning: string | null
}
export interface PullFile {
  path: string
  added: number
  removed: number
  code: 'A' | 'M' | 'D' | 'R'
  viewed: boolean
}

export interface IssueChoice {
  id: string
  name: string
}
/** A team, or a project of a tracker. */
export interface IssueGroup extends IssueChoice {
  key: string
}

export interface IssueQuery {
  /** One of the source's own; empty: its first. */
  filter: string
  group: string | null
  /** Asked of the service; empty: the list of the filter. */
  search: string
  limit: number
}
export interface IssueList {
  rows: IssueRow[]
  /** There are more than were asked for. */
  more: boolean
  /** Why the search was read in another way than it was typed. */
  note: string | null
  filters: readonly string[]
  can: readonly ('search' | 'groups' | 'create')[]
}

export interface IssuePage extends IssueRow {
  can: readonly IssueAct[]
  body: string
  created: number | null
  talk: Talk[]
  /** The kind it is (`Bug`) and the team or project it is in. */
  type: string
  group: string
  /** What it can be set to. A state of Jira is a step of its workflow. */
  states: IssueChoice[]
  assignees: IssueChoice[]
  priorities: IssueChoice[]
  /** What of these it is now, by id. */
  now: { state: string | null; assignee: string | null; priority: string | null }
  /** What a worktree for it is called, and its branch. */
  work: { name: string; branch: string }
  warning: string | null
}

/** What to change; what is missing stays. `assignee`: an id, `@me`, or null for nobody. */
export interface IssueChange {
  state?: string
  assignee?: string | null
  priority?: string
}
export interface NewIssue {
  group: string
  title: string
  body: string
  type: string | null
}

export interface Job {
  id: string
  name: string
  state: Outcome
  /** How long it ran, or runs already. */
  seconds: number | null
  steps: { name: string; state: Outcome }[]
  /** It stands for a run elsewhere: its page there. It has no log here. */
  link: string | null
}
export interface RunPage extends RunRow {
  can: readonly RunAct[]
  jobs: Job[]
  checkout: string | null
}

export interface BoardCard {
  /** What moves. */
  id: string
  kind: 'issue' | 'pull_request' | 'draft_issue'
  title: string
  number: number
  url: string
  /** `acme/shop`; empty for a draft. */
  repo: string
  state: PullState
  /** The column it is in; null: none. */
  status: string | null
}
export interface Board {
  id: string
  url: string
  columns: IssueChoice[]
  /** What moving a card writes; null: the board has no columns to move it to. */
  field: string | null
  cards: BoardCard[]
  /** There are more cards than were read. */
  more: boolean
}
export interface BoardName {
  id: string
  title: string
  owner: string
  closed: boolean
}

/** What a task for an issue or a pull request starts with. */
export interface WorkBrief {
  title: string
  text: string
  url: string
}

/** Something of a source: the project, the repository it is read in, and its id. */
export interface ForgeKey {
  root: string
  cwd: string
  id: string
}
export interface ListKey {
  root: string
  cwd: string
  /** The source of the list. */
  source: string
  state: ListState
}
export type CountedPart = 'pulls' | 'issues'
/** How many open ones a list had when it was read last. */
export interface Count {
  part: CountedPart
  cwd: string
  source: string
  n: number
  /** There may be more: the list was not read to its end. */
  more: boolean
}
export interface IssueListKey extends IssueQuery {
  root: string
  cwd: string
  source: string
}
