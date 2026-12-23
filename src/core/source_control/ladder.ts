import { BranchState } from './state'

/** What is known of the branch's pull request; `unavailable`: it could not be looked up (no `gh`, signed out, another host). */
export type PrKnown = 'loading' | 'none' | 'open' | 'merged' | 'closed' | 'unavailable'

export const PrKnown = {
  /** From a host's word for the state. */
  ofState(state: string): PrKnown {
    const word = state.toLowerCase()
    return word === 'merged' || word === 'closed' ? word : 'open'
  }
}

/** `stage`: everything; `publish`: the first push; `sync`: pull, then push. */
export type Kind = 'stage' | 'commit' | 'publish' | 'push' | 'pull' | 'sync' | 'force_push' | 'create_pr'

/** The panel's main button. */
export interface Primary {
  kind: Kind
  enabled: boolean
  /** The key of its tooltip: what it does, or why it is off. */
  reason: string
  /** Commits to push and to pull, for the label. */
  ahead: number
  behind: number
}

const ready = (kind: Kind, reason: string, { ahead, behind } = { ahead: 0, behind: 0 }): Primary => ({ kind, enabled: true, reason, ahead, behind })
const blocked = (reason: string): Primary => ({ kind: 'commit', enabled: false, reason, ahead: 0, behind: 0 })

/** The next step for the branch: commit (stage first), get it onto its remote, then, all clean and without a pull request, Create PR. */
export function primary(s: BranchState, hasMessage: boolean, busy: boolean, pr: PrKnown): Primary {
  if (busy) return blocked('sc.why_busy')
  if (s.conflicts) return blocked('sc.why_conflicts')
  if (s.staged) return hasMessage ? ready('commit', 'sc.why_commit') : blocked('sc.why_message')
  if (s.changes) return ready('stage', 'sc.why_stage')
  if (!s.upstream) return firstPush(s, pr)
  const { ahead, behind } = s.upstream
  if (ahead && behind) return s.force_lease ? ready('force_push', 'sc.why_force_push', s.upstream) : ready('sync', 'sc.why_sync', s.upstream)
  if (behind) return ready('pull', 'sc.why_pull', s.upstream)
  if (ahead) return ready('push', 'sc.why_push', s.upstream)
  return canCreatePr(s, pr) ? ready('create_pr', 'sc.why_create_pr') : blocked('sc.why_clean')
}

function firstPush(s: BranchState, pr: PrKnown): Primary {
  if (s.branch === null) return blocked('sc.why_detached')
  if (s.remote === null) return blocked('sc.why_no_remote')
  if (pr === 'loading') return blocked('sc.why_checking')
  if (pr === 'merged') return blocked('sc.why_merged')
  return ready('publish', 'sc.why_publish')
}

/** A branch other than the base, without a pull request. */
const isReviewable = (s: BranchState, pr: PrKnown): boolean =>
  pr === 'none' && s.branch !== null && BranchState.baseBranch(s) !== null && !BranchState.onBase(s)

/** A pull request can be opened right now: nothing uncommitted, level with the upstream. */
export const canCreatePr = (s: BranchState, pr: PrKnown): boolean =>
  isReviewable(s, pr) && s.changes === 0 && s.upstream !== null && s.upstream.ahead === 0 && s.upstream.behind === 0

/** What "Create PR" does first on a branch that is not ready. */
export interface Prepare {
  commit: boolean
  publish: boolean
  push: boolean
}

/**
 * The steps that make the branch ready for a pull request; null when Create PR does not apply (there is one, conflicts, the branch is
 * behind, nothing to review) or a commit has no message yet.
 */
export function createPrIntent(s: BranchState, hasMessage: boolean, pr: PrKnown): Prepare | null {
  const commit = s.changes > 0
  if (!isReviewable(s, pr) || s.conflicts || (commit && !hasMessage)) return null
  if (!s.upstream) return s.remote !== null && (commit || s.ahead_of_base) ? { commit, publish: true, push: false } : null
  // A branch that is behind needs the user's own pull first.
  return s.upstream.behind === 0 && (commit || s.upstream.ahead) ? { commit, publish: false, push: true } : null
}
