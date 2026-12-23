import { type Automation, Draft, type PrecheckResult, type Run, RunStatus, schedule, update } from '../../core/automations'
import { isZone, Zone } from '../../core/automations/zone'
import * as home from '../../core/home'
import { now } from '../../core/model'
import { samePath } from '../../core/util/paths'
import { list as worktrees } from '../../core/worktrees'
import type { AutomationDraft, AutomationInfo, AutomationRun, SchedulePreview } from '../../shared/automations'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** The next times an editor shows. */
const NEXT = 3
const OUTPUT_LENGTH = 2000

export function previewOf(rule: string, timezone: string, at: number): SchedulePreview {
  const pace = schedule.describe(rule)
  if (pace.kind === 'invalid') return { pace, next: [], error: 'schedule' }
  if (!isZone(timezone)) return { pace, next: [], error: 'timezone' }
  const [parsed, zone, next] = [schedule.parse(rule), Zone.of(timezone), [] as number[]]
  for (let after = at; next.length < NEXT;) {
    const time = schedule.nextAfter(parsed, at, after, zone)
    if (time === null) break
    next.push(after = time)
  }
  return { pace, next, error: null }
}

function checkSays({ timed_out, error, exit_code, duration_ms }: PrecheckResult): string {
  if (timed_out) return text('automations.check_slow', { n: Math.max(1, Math.floor(duration_ms / 1000)) })
  if (error !== null) return text('automations.check_broken', { why: error })
  return exit_code === null ? text('automations.check_stopped') : text('automations.check_code', { code: exit_code })
}

export function runOf(run: Run, session: string | null, result: string | null): AutomationRun {
  const check = run.precheck
  const end = run.finished_at
  return {
    id: run.id, status: run.status, manual: run.trigger === 'manual', at: run.occurrences > 1 ? (run.last_occurrence_at ?? run.scheduled_for) : run.scheduled_for,
    took: end !== null && run.dispatched_at !== null ? Math.max(0, end - run.dispatched_at) : null, session, result, error: check && run.status === 'gated' ? checkSays(check) : run.error,
    output: check && run.status === 'gated' ? [check.stdout, check.stderr].filter((part) => part.trim()).join('\n').slice(-OUTPUT_LENGTH) || null : null, times: run.occurrences
  }
}

/** Prompts that agents run by themselves on a schedule. */
export const automationsFeature = (app: App) => {
  const { automations: scheduler } = app
  const change = <T,>(work: Parameters<typeof update<T>>[0]): T => {
    const result = update(work)
    scheduler.check()
    return result
  }
  const infoOf = (automation: Automation): AutomationInfo => {
    const last = scheduler.book.latestRun(automation.id)
    return {
      ...Draft.of(automation), agent: automation.agent, missed_run_grace_minutes: automation.missed_run_grace_minutes, id: automation.id, pace: schedule.describe(automation.schedule),
      next: automation.enabled && automation.next_run_at < schedule.NEVER ? automation.next_run_at : null, last: last && { status: last.status, at: last.scheduled_for },
      open: app.workspaces.all().some(({ root }) => samePath(root, automation.workspace))
    }
  }

  return {
    call: {
      /** Makes one, or changes the one with this id; returns its id. */
      save: (id: string | null, draft: AutomationDraft): string => change((book) => (id === null ? book.create(draft, now()) : book.edit(id, draft, now())).id),
      remove: (id: string): void => void change((book) => book.remove(id)),
      setEnabled: (id: string, on: boolean): void => void change((book) => book.setEnabled(id, on, now())),
      /** Starts it now, whatever its schedule and its check say; the session that works on it. `rerunOf`: the run it repeats. */
      runNow: async (id: string, rerunOf: string | null = null): Promise<string | null> => (await app.runAutomation(id, rerunOf)).session,
      preview: (rule: string, timezone: string): SchedulePreview => previewOf(rule, timezone, now()),
      /** The folders of a workspace one can run in, besides the workspace itself. */
      folders: async (root: string): Promise<{ path: string; branch: string | null; shown: string }[]> =>
        (await worktrees(root).catch(() => [])).filter(({ is_main }) => !is_main).map(({ path, branch }) => ({ path, branch, shown: home.short(path) }))
    },
    live: {
      list: snapshot<'all', AutomationInfo[]>(() => scheduler.book.automations.map(infoOf), (_key, changed) => {
        const stops = [scheduler.on('change', changed), app.workspaces.on('change', changed)]
        return () => stops.forEach((stop) => stop())
      }),
      /** What came of one, the newest first. */
      runs: snapshot<string, AutomationRun[]>((id) => {
        const automation = scheduler.book.get(id)
        const sessions = app.sessions.all().find(({ root }) => automation && samePath(root, automation.workspace))?.orchestrator
        return scheduler.book.runsOf(id).map((run) => {
          const known = run.session !== null && sessions?.run(run.session) ? run.session : null
          return runOf(run, known, known && RunStatus.isFinal(run.status) ? (sessions!.reportOf(known)?.text ?? null) : null)
        })
      }, (_id, changed) => {
        const stops = [scheduler.on('change', changed), app.sessions.on('report', changed)]
        return () => stops.forEach((stop) => stop())
      })
    }
  }
}
