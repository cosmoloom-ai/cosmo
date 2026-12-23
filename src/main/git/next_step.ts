import { BranchState } from '../../core/source_control'
import type { Step, StepKind } from '../../shared/review'
import type { BranchPull } from './pulls'

/** What decides the next step beside git's state. */
export interface Facts {
  /** Files the commit would take: those of the session where several share the folder, else all. */
  files: number
  /** The checkout is a worktree, which can go when its work is merged. */
  worktree: boolean
  /** The branch had commits of its own at some time. */
  moved: boolean
}

export interface Next {
  step: Step | null
  more: StepKind[]
}

const step = (kind: StepKind, n = 0, into: string | null = null, waits: string | null = null): Step => ({ kind, n, into, waits })

/**
 * The one step that leads on: solve what stands in the way, commit, get level with the remote, open a pull request, merge, clean up.
 * Without GitHub the branch is merged here. `more`: the other steps that make sense, for the menu.
 */
export function nextStep(s: BranchState, { known, pull }: BranchPull, { files, worktree, moved }: Facts): Next {
  const base = BranchState.baseBranch(s)
  const [ahead, behind] = [s.upstream?.ahead ?? 0, s.upstream?.behind ?? 0]
  const onBase = BranchState.onBase(s) || s.branch === null || base === null
  const canPublish = s.branch !== null && !s.upstream && s.remote !== null
  const more: StepKind[] = []
  if (s.upstream && ahead > 0 && behind === 0) more.push('push')
  if (canPublish && (onBase || s.ahead_of_base > 0)) more.push('publish')
  if (behind > 0 && ahead === 0) more.push('pull')
  if (!onBase && s.ahead_of_base > 0) {
    if (known === 'none' || known === 'closed') more.push('open_pr')
    if (known === 'open') more.push('merge_pr')
    more.push('merge', 'update')
  }
  const main = mainStep()
  return { step: main, more: more.filter((kind) => kind !== main?.kind) }

  function mainStep(): Step | null {
    if (s.conflicts > 0) return step('resolve', s.conflicts)
    if (s.operation) return step('continue', 0)
    if (files > 0) return step('commit', files)
    if (ahead > 0 && behind > 0) return s.force_lease ? step('force_push', ahead) : step('sync', ahead + behind)
    if (behind > 0) return step('pull', behind)
    if (onBase) return ahead > 0 ? step('push', ahead) : canPublish ? step('publish', 0) : null
    if (known === 'merged' && ahead === 0) return worktree ? step('clean_up') : null
    if (known === 'open' && pull) return openPull(pull)
    if (s.ahead_of_base === 0) return worktree && moved ? step('clean_up') : null
    if (known === 'loading') return step('open_pr', 0, base, 'review.waits_pr')
    if (known === 'unavailable') return step('merge', s.ahead_of_base, base)
    return step('open_pr', 0, base)
  }

  function openPull({ number, checks, conflicts, draft }: NonNullable<BranchPull['pull']>): Step {
    if (ahead > 0) return step('push', ahead)
    if (conflicts) return step('update', 0, base)
    if (checks.failed > 0) return step('fix_checks', checks.failed)
    return step('merge_pr', number, base, draft ? 'review.waits_draft' : checks.running > 0 ? 'review.waits_checks' : null)
  }
}
