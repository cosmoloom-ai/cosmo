import { logWarn, type Store } from '../store'
import { newId } from '../model'
import { limiter } from '../util/async'
import { reason as whyFailed } from '../util/paths'
import { forget, now as unixNow } from '../worktree_meta'
import { worktreeConfig } from '../worktree_setup'
import { remove } from '../worktrees'
import { type Candidate, evaluate, type Evaluation, GRACE, KeepCause } from './decide'
import { type Live, lookAgain, scan, sizeAt } from './evidence'
import { type Policy, Rules } from './rules'
import { type Outcome, policyFor, type Run, type RunRow, Settings, type Trigger } from './settings'

/** A worktree and what the rules do with it. */
export interface PreviewRow {
  candidate: Candidate
  evaluation: Evaluation
}

/** What the rules would remove and keep, and why: what goes first, then by size. */
export function preview(candidates: Candidate[], policy: Policy, now: number): PreviewRow[] {
  const rows = candidates.map((candidate) => ({ candidate, evaluation: evaluate(candidate, policy, now) }))
  const goes = (row: PreviewRow): number => Number(row.evaluation.action === 'delete')
  return rows.sort((a, b) => goes(b) - goes(a) || (b.candidate.size ?? 0) - (a.candidate.size ?? 0))
}

/** Worktrees listed in a report. */
const REPORT_ROWS = 250
const ORDER: Record<Outcome, number> = { removed: 0, failed: 1, kept: 2 }

/** A run started while another one goes on would look at what that one is removing. */
const oneAtATime = limiter(1)

/**
 * Remove the worktrees of one repository that the rules mark, and file the report. `live` is asked again before each one is removed:
 * meanwhile an agent may have started there.
 */
export const run = (root: string, store: Store, live: () => Live, trigger: Trigger, now: number): Promise<Run> =>
  oneAtATime(async () => {
    const started = unixNow()
    const policy = policyFor(store)
    const rows: RunRow[] = []
    for (const found of await scan(root, store, live(), false)) {
      const evaluation = evaluate(found, policy, now)
      if (evaluation.action === 'delete') {
        const row = await removeOne(root, store, live, found, now)
        if (row) rows.push(row)
      } else if (!KeepCause.unwatched(evaluation.cause)) rows.push(rowOf(found, 'kept', evaluation))
    }
    const count = (outcome: Outcome): number => rows.filter((row) => row.outcome === outcome).length
    const report: Run = {
      id: newId('cleanup'),
      trigger,
      root,
      started,
      finished: unixNow(),
      removed: count('removed'),
      kept: count('kept'),
      failed: count('failed'),
      freed: rows.reduce((bytes, row) => bytes + (row.outcome === 'removed' ? (row.size ?? 0) : 0), 0),
      rows: rows.sort((a, b) => ORDER[a.outcome] - ORDER[b.outcome]).slice(0, REPORT_ROWS)
    }
    try {
      Settings.fileReport(report)
    } catch (e) {
      logWarn(`cleanup report: ${whyFailed(e)}`)
    }
    return report
  })

const rowOf = ({ path, name, branch }: Candidate, outcome: Outcome, evaluation: Evaluation): RunRow =>
  ({ path, name, branch, outcome, reason: evaluation.reason, keep_cause: evaluation.action === 'keep' ? evaluation.cause : null })

/** Look at a marked worktree again and remove it if it still has to go; null when it is gone already. */
async function removeOne(root: string, store: Store, live: () => Live, { path }: Candidate, now: number): Promise<RunRow | null> {
  // The slow part first: git's word, and the user's, are then as fresh as they can be.
  const size = await sizeAt(path)
  const fresh = await lookAgain(root, store, live(), path)
  if (!fresh) return null
  const evaluation = evaluate(fresh, policyFor(store), now)
  if (evaluation.action === 'keep') return { ...rowOf(fresh, 'kept', evaluation), kept_on_recheck: true, size }
  try {
    const { branch_kept } = await remove(root, path, worktreeConfig(store), false, true)
    forget(store, path)
    return { ...rowOf(fresh, 'removed', evaluation), ...(branch_kept !== null && { branch_kept }), size }
  } catch (e) {
    return { ...rowOf(fresh, 'failed', evaluation), size, error: whyFailed(e) }
  }
}

/** Whether a scheduled run is due: a rule is on, and the last one is an hour old. */
export const scheduledDue = (settings: Settings, now: number): boolean => Rules.anyEnabled(settings.rules) && now >= settings.last_scheduled + GRACE

/** Bytes for people: `512 B`, `3.0 MB`. */
export function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const power = Math.min(4, Math.floor(Math.log2(bytes) / 10))
  return `${(bytes / 1024 ** power).toFixed(1)} ${['KB', 'MB', 'GB', 'TB'][power - 1]}`
}
