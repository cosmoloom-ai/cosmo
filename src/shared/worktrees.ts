import type { KeepCause, ProjectPolicy, Reason, Rules, Run } from '../core/cleanup'
import type { Clash } from '../core/conflict_radar'
import type { Reference } from '../core/work_items'
import type { CardPr } from '../core/worktree_create'
import type { SetupPolicy } from '../core/worktree_meta'
import type { Removal, Status } from '../core/worktrees'

/** A repository inside a task folder. */
export interface TreeMember {
  id: string
  path: string
  branch: string | null
  dirty: number
  ahead: number
  /** Why git could not tell. */
  error: string | null
}

/** A checkout of the project: the main folder, a worktree, or a task folder with several repositories. */
export interface Tree {
  path: string
  name: string
  branch: string | null
  is_main: boolean
  locked: boolean
  /** Its folder is not there any more. */
  gone: boolean
  /** Null: git could not tell, which is not the same as "no changes". */
  status: Status | null
  /** Its state is on the way: this is the first look. */
  reading: boolean
  /** What an agent last said about where it is, and the state it gave it: one of `STATUSES`, or a word of its own. */
  comment: string
  card: string | null
  pinned: boolean
  /** What its agents say makes no notice. */
  muted: boolean
  /** The worktree it is part of, by its folder. */
  parent: string | null
  pull: CardPr | null
  /** Where others change the same code. */
  clashes: { path: string; name: string; files: Clash[] }[]
  /** Issues and tickets it is for. */
  links: Reference[]
  members: TreeMember[] | null
}

/** A worktree being made. */
export interface TreeJob {
  id: number
  name: string
  step: '' | 'fetch' | 'checkout' | 'copy' | 'cancelling' | 'setup'
  /** What its setup printed last. */
  line?: string
  /** Why it did not work; null while it runs. */
  failed: string | null
}

export interface TreeList {
  trees: Tree[]
  jobs: TreeJob[]
  /** The branch the others are measured from. */
  base: string | null
  /** The project is a folder of several repositories: its worktrees are task folders. */
  several: boolean
}

/** What removing a worktree would lose. */
export interface TreeLoss extends Removal {
  /** The titles of the sessions that work there now. */
  agents: string[]
  /** How many terminals are open in it. */
  terminals: number
  /** The project has a script that runs before a worktree goes. */
  archive: boolean
}

/** A worktree the user agreed to lose. `force`: with the changes that are only there. */
export interface Doomed {
  path: string
  force: boolean
}

/** What came of removing several. */
export interface Removals {
  removed: number
  /** Branches that stayed: they have commits that are nowhere else. */
  kept: string[]
  /** Why one could not go. */
  failed: string[]
}

export interface NewTree {
  /** Empty: Cosmo finds one. */
  name: string
  /** Empty: the base branch. */
  from: string
  pr: number | null
  issue: { name: string; branch: string; url: string } | null
  parent: string | null
  /** The lane of the board it starts in. */
  status?: string | null
  /** Runs the project's setup in it, and the commands of its terminals. */
  setup: boolean
}

export interface NewTreeForm {
  base: string | null
  setup: { policy: SetupPolicy; commands: string[] }
  /** The local base has commits its remote lacks: a worktree from the remote would not have them. */
  behind: { local: string; remote: string; commits: number } | null
}

export type { Removal }

export interface CleanupRow {
  path: string
  name: string
  branch: string | null
  size: number | null
  goes: boolean
  reason: Reason | null
  cause: KeepCause | null
  waiting: { elapsed_days: number; after_days: number } | null
}
export interface CleanupState {
  rules: Rules
  project: ProjectPolicy
  runs: Run[]
}
