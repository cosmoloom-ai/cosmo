import * as cleanup from '../core/cleanup'
import { t } from '../core/i18n'
import { ago } from '../core/model'
import { Store } from '../core/store'
import { cardPrs } from '../core/worktree_create'
import * as meta from '../core/worktree_meta'
import { pad, type Context } from './context'

/** What the cleanup rules would delete or keep here, and why. */
export async function preview(c: Context): Promise<void> {
  const here = process.cwd()
  const root = await meta.mainCheckout(here)
  if (root === null) throw new Error(`${here} is not in a git repository`)
  const store = new Store(root)
  const [open, merged_prs, active] = await Promise.all([cardPrs(root), cleanup.mergedPrs(root), meta.worktreeOf(here)])
  const live = { ...cleanup.Live.default(), open_prs: new Map([...open].map(([branch, pr]) => [branch, pr.number])), merged_prs, active }
  const rows = cleanup.preview(await cleanup.scan(root, store, live, true), cleanup.policyFor(store), meta.now())
  const json = rows.map(({ candidate, evaluation }) => ({
    path: candidate.path,
    name: candidate.name,
    branch: candidate.branch,
    size: candidate.size,
    lastActivity: candidate.last_activity,
    evaluation
  }))
  c.answer(json, () => {
    if (!cleanup.Rules.anyEnabled(cleanup.Settings.load().rules)) c.say('No cleanup rule is on (Settings › Workspace Cleanup).')
    for (const { candidate, evaluation } of rows) {
      const size = candidate.size === null ? '' : cleanup.humanSize(candidate.size)
      c.say(`${pad(candidate.name, 40)} ${size.padStart(10)}  ${why(evaluation)}`)
    }
  })
}

function why(e: cleanup.Evaluation): string {
  if (e.action === 'delete') return `delete (${t(cleanup.Reason.key(e.reason))})`
  const waiting = e.waiting ? `, ${e.waiting.elapsed_days} of ${e.waiting.after_days} days` : ''
  return `keep (${t(cleanup.KeepCause.key(e.cause))}${waiting})`
}

/** The recent runs. */
export function report(c: Context): void {
  const { runs } = cleanup.Settings.load()
  c.answer(runs, () => {
    if (runs.length === 0) c.say('No cleanup has run yet.')
    for (const run of runs) {
      const freed = cleanup.humanSize(run.freed)
      c.say(`${run.root}  ${ago(run.finished)}  removed ${run.removed} · kept ${run.kept} · failed ${run.failed} · ${freed} reclaimed`)
      for (const row of run.rows) if (row.outcome !== 'kept') c.say(`    ${row.outcome} ${row.name}${row.error ? `: ${row.error}` : ''}`)
    }
  })
}

export function run(): never {
  throw new Error('cleanup rules run from the app (Settings › Workspace Cleanup › Run now), which knows the agents and terminals running in each worktree')
}
