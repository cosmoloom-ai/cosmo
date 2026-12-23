import type { GitState } from './evidence'
import { type Policy, Rules } from './rules'

const DAY = 86_400
/** A worktree used this recently (seconds) is never removed. */
export const GRACE = 3600

/** The rule that marks a worktree. */
export type Reason = 'merged' | 'unchanged' | 'inactive'

export const Reason = {
  /** The key of its text. */
  key: (reason: Reason): string => `cleanup.reason_${reason}`
}

/** What stands in the way of removing a worktree. */
export type Blocker =
  | 'main_worktree' | 'pinned' | 'active_workspace' | 'live_agent' | 'running_terminal' | 'mission' | 'open_pr' | 'dirty_files'
  | 'unpushed_commits' | 'ignored_files' | 'unknown_base' | 'git_status_error' | 'archive_script' | 'locked'

const KEEP_KEYS = {
  not_removable: 'not_removable',
  project_off: 'project_off',
  rules_off: 'rules_off',
  pinned: 'pinned',
  no_rule_matched: 'no_rule',
  waiting: 'waiting',
  recently_active: 'recent',
  active_workspace: 'active',
  agent_running: 'agent',
  open_pr: 'open_pr',
  terminal_running: 'terminal',
  of_mission: 'mission',
  uncommitted_changes: 'uncommitted',
  unpushed_commits: 'unpushed',
  ignored_files: 'ignored',
  git_unknown: 'git_unknown',
  archive_script: 'archive_script'
}

/** Why a worktree stays: the first cause that holds. */
export type KeepCause = keyof typeof KEEP_KEYS

export const KeepCause = {
  /** The key of its text. */
  key: (cause: KeepCause): string => `cleanup.keep_${KEEP_KEYS[cause]}`,
  /** No rule looks at such a worktree; reports leave it out. */
  unwatched: (cause: KeepCause): boolean => cause === 'not_removable' || cause === 'project_off' || cause === 'rules_off'
}

/** A rule that waits for more days. */
export interface Waiting {
  elapsed_days: number
  after_days: number
}

/** What the rules do with a worktree now. */
export type Evaluation = { action: 'delete'; reason: Reason } | { action: 'keep'; cause: KeepCause; reason: Reason | null; waiting: Waiting | null }

export const Evaluation = {
  keep: (cause: KeepCause, reason: Reason | null = null, waiting: Waiting | null = null): Evaluation => ({ action: 'keep', cause, reason, waiting })
}

/** A worktree as cleanup sees it. */
export interface Candidate {
  root: string
  path: string
  name: string
  branch: string | null
  is_main: boolean
  /** Its card status (`todo`, `in-review`…). */
  status: string | null
  /** The rules on content it meets. */
  reasons: Reason[]
  blockers: Blocker[]
  /** Unix seconds. */
  last_activity: number
  git: GitState
  /** Bytes on disk; null when not measured. */
  size: number | null
  /** The open pull request of its branch. */
  open_pr: number | null
}

/** What keeps a marked worktree, in the order it is named: work in use, work on disk, then what is not known. */
const PROTECTIONS: [Blocker, KeepCause][] = [
  ['active_workspace', 'active_workspace'],
  ['live_agent', 'agent_running'],
  ['running_terminal', 'terminal_running'],
  ['mission', 'of_mission'],
  ['open_pr', 'open_pr'],
  ['dirty_files', 'uncommitted_changes'],
  ['unpushed_commits', 'unpushed_commits'],
  ['ignored_files', 'ignored_files'],
  ['archive_script', 'archive_script'],
  ['unknown_base', 'git_unknown'],
  ['git_status_error', 'git_unknown'],
  ['locked', 'git_unknown']
]

function protection({ blockers }: Candidate, { keep_when }: Rules): KeepCause | null {
  const counts = (blocker: Blocker): boolean => blockers.includes(blocker) && (blocker !== 'ignored_files' || keep_when === 'any_local_files')
  return PROTECTIONS.find(([blocker]) => counts(blocker))?.[1] ?? null
}

/** The rule that marks the worktree, `merged` first; else how long the nearest one still waits. */
function marking({ reasons }: Candidate, rules: Rules, idle: number): { reason: Reason | null; waiting: Waiting | null } {
  if (rules.merged.enabled && reasons.includes('merged')) return { reason: 'merged', waiting: null }
  const applying = (['unchanged', 'inactive'] as const).filter((reason) => rules[reason].enabled && (reason === 'inactive' || reasons.includes(reason)))
  const due = applying.find((reason) => idle >= rules[reason].after_days * DAY)
  if (due) return { reason: due, waiting: null }
  const [nearest] = applying.map((reason) => rules[reason].after_days).sort((a, b) => a - b)
  return { reason: null, waiting: nearest === undefined ? null : { elapsed_days: Math.floor(idle / DAY), after_days: nearest } }
}

/** The one decision: delete or keep a worktree at `now`. */
export function evaluate(c: Candidate, { source, rules }: Policy, now: number): Evaluation {
  const { keep } = Evaluation
  if (c.is_main || c.blockers.includes('main_worktree')) return keep('not_removable')
  if (source === 'project_off') return keep('project_off')
  if (!Rules.anyEnabled(rules)) return keep('rules_off')
  if (c.blockers.includes('pinned')) return keep('pinned')
  const idle = Math.max(0, now - c.last_activity)
  const { reason, waiting } = marking(c, rules, idle)
  if (reason === null) return waiting ? keep('waiting', null, waiting) : keep('no_rule_matched')
  if (idle < GRACE) return keep('recently_active', reason)
  const cause = protection(c, rules)
  if (cause) return keep(cause, reason)
  // It goes only on git's word that nothing is uncommitted.
  if (c.git.clean === null) return keep('git_unknown', reason)
  return c.git.clean ? { action: 'delete', reason } : keep('uncommitted_changes', reason)
}
