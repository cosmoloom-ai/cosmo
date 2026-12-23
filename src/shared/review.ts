import type { AgentKind } from '../core/providers'
import type { DiffLine } from '../core/git'

/** A checkout (the main folder or a worktree) of an open workspace. */
export interface Checkout {
  root: string
  cwd: string
}

/** The four places a change can be in: a file may be in several at once, with different lines in each. */
export type Part = 'conflict' | 'staged' | 'changed' | 'committed'
export const PARTS: readonly Part[] = ['conflict', 'staged', 'changed', 'committed']

/** What to show: `run`: as this session sees it · `against`: everything since this revision, in one list, instead of the parts. */
export interface ChangesKey extends Checkout {
  run: string | null
  against: string | null
}

export interface ChangeRow {
  path: string
  /** Where a renamed file was. */
  old_path: string | null
  part: Part
  /** git's two letters; `??`: untracked. */
  code: string
  added: number
  removed: number
  /** The sessions that changed it, by id; only told where several work in the same folder. */
  by: string[]
  /** The user looked at it as it is now. */
  viewed: boolean
}

/** A session that works in the same folder. */
export interface Author {
  run: string
  title: string
  agent: AgentKind
}

/** What the one button does next. */
export type StepKind =
  | 'resolve' | 'continue' | 'commit' | 'pull' | 'sync' | 'push' | 'publish' | 'force_push' | 'open_pr' | 'fix_checks' | 'update' | 'merge_pr' | 'merge' | 'clean_up'
export interface Step {
  kind: StepKind
  /** Files, conflicts, commits or failed checks it is about. */
  n: number
  /** The branch it goes to. */
  into: string | null
  /** The key of why it has to wait. */
  waits: string | null
}

export type ChecksState = 'none' | 'running' | 'failed' | 'passed'

/** A branch's pull request, in a few words. */
export interface PullBrief {
  number: number
  title: string
  url: string
  state: 'open' | 'merged' | 'closed'
  draft: boolean
  checks: { passed: number; failed: number; running: number }
  /** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED`; empty: nobody has to. */
  review: string
  /** It cannot be merged before its conflicts with the base are solved. */
  conflicts: boolean
}

export type Paused = 'merge' | 'rebase' | 'cherry_pick' | 'revert'

export interface Changes {
  /** The checkout's top folder: what the paths start from. */
  cwd: string
  branch: string | null
  /** What the committed part is measured from (`main`); null in the main folder. */
  base: string | null
  upstream: { name: string; ahead: number; behind: number } | null
  rows: ChangeRow[]
  /** Rows left out, as there are too many. */
  cut: number
  authors: Author[]
  paused: Paused | null
  step: Step | null
  /** Other steps that make sense now, for the menu. */
  more: StepKind[]
  pull: PullBrief | null
}

/** Files and lines changed in a folder. */
/** One of the repositories in a folder that is none itself. */
export interface InnerRepository {
  /** Its path in the folder. */
  id: string
  path: string
  files: number | null
  /** null: no branch is checked out, or git cannot tell. */
  branch: string | null
  /** Commits the remote does not have; null: the branch is not there yet. */
  ahead: number | null
}

/** What came of doing something in several repositories at once. */
export interface Together {
  /** The repositories it was done in, by their path in the folder. */
  done: string[]
  failed: { id: string; why: string }[]
  /** Takes it back in all of them; null: it cannot be. */
  undo: string | null
}

export interface Counts {
  files: number
  added: number
  removed: number
}

/** One file to show, as it is in `part`. */
export interface DiffKey extends Checkout {
  run: string | null
  against: string | null
  part: Part
  path: string
  old_path: string | null
  code: string
}

export interface FileDiff {
  path: string
  old_path: string | null
  /** `same`: nothing changed but its mode, or nothing at all · `large`: too long to show at once. */
  kind: 'text' | 'binary' | 'same' | 'large'
  /** Its content is a picture, which can be shown as one. */
  picture: boolean
  lines: DiffLine[]
  /** Changes when the diff does: a hunk is only applied to the diff it was picked in. */
  stamp: string
  /** For each line the session that wrote it (an index in `authors`), or -1; null where nothing is known. */
  marks: number[] | null
  authors: Author[]
  /** Single hunks can be staged and thrown away: not in a new, deleted or untracked file, which goes as a whole. */
  partial: boolean
}

/** Changed lines picked in a diff: ranges of old numbers for removed ones, of new numbers for added ones. */
export interface Picked {
  removed: [from: number, to: number][]
  added: [from: number, to: number][]
}

/** What a commit came to. */
export interface Committed {
  hash: string
  subject: string
  files: number
  /** For the message's Undo; null for a merge. */
  undo: string | null
}
