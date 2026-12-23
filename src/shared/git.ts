import type { Commit } from '../core/git'
import type { ChangedFile } from '../core/git/changes'

export interface BranchRow {
  name: string
  /** The commit it is at. */
  hash: string
  /** Unix seconds of its last commit. */
  time: number
  /** Commits only on it, and only on the base. */
  ahead: number
  behind: number
  current: boolean
  /** The folder it is checked out in, when that is another one. */
  worktree: string | null
}
export interface RefRow {
  name: string
  hash: string
  time: number
}
export interface StashRow {
  /** `stash@{0}`. */
  ref: string
  hash: string
  message: string
  time: number
}

/** Everything a checkout can go to. */
export interface Places {
  /** The branch checked out; null: a commit without one. */
  current: string | null
  head: string | null
  /** What branches are measured against. */
  base: string | null
  branches: BranchRow[]
  remotes: RefRow[]
  tags: RefRow[]
  stashes: StashRow[]
}

export interface HistoryKey {
  root: string
  cwd: string
  /** Only what leads to this branch, tag or commit; null: everything. */
  ref: string | null
  limit: number
}
export interface History {
  commits: Commit[]
  /** There are older ones. */
  more: boolean
}

/** Two places in the history beside each other. */
export interface Comparison {
  /** Commits only `to` has, newest first. */
  commits: Commit[]
  files: ChangedFile[]
  /** Commits only `from` has. */
  behind: number
}

/** `soft`: the changes stay, staged · `mixed`: they stay · `hard`: they go. */
export type ResetMode = 'soft' | 'mixed' | 'hard'

export interface HeadInfo {
  message: string
  /** Others may have it: changing it means a forced push. */
  pushed: boolean
}
