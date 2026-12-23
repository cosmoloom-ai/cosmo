import type { AutomationDraft, AutomationInfo, AutomationRun, Pace, RunState } from '../../../shared/automations'
import type { Status } from '../../kit/status'
import { t } from '../../lib/i18n'

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export const two = (n: number): string => String(n).padStart(2, '0')

/** `Weekdays at 09:00`. */
export function paceText(pace: Pace): string {
  switch (pace.kind) {
    case 'hourly':
      return t('automations.sched.hourly', { minute: two(pace.minute) })
    case 'weekly':
      return t('automations.sched.weekly', { day: t(`automations.day.${DAYS[pace.day]}`), time: `${two(pace.hour)}:${two(pace.minute)}` })
    case 'custom':
      return pace.value
    case 'invalid':
      return t('automations.sched.invalid')
    default:
      return t(`automations.sched.${pace.kind}`, { time: `${two(pace.hour)}:${two(pace.minute)}` })
  }
}

/** How a run stands, by the colours sessions have. */
export const RUN_STATUS: Record<RunState, Status> = { starting: 'working', running: 'working', finished: 'done', gated: 'idle', missed: 'idle', unavailable: 'error', failed: 'error' }

/** `4 min`, `1 h 20 min`. */
export function tookText(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return t('automations.took_seconds', { n: Math.max(1, seconds) })
  return minutes < 60 ? t('automations.took_minutes', { n: minutes }) : t('automations.took_hours', { h: Math.floor(minutes / 60), m: minutes % 60 })
}

/** The first line of what a run reported, without its marks. */
export const firstLine = (text: string): string => (/\S.*/.exec(text)?.[0] ?? '').replace(/^[#>*\s-]+|\*\*|`/g, '')
export const runSays = ({ result, error }: AutomationRun): string => firstLine(result ?? error ?? '')

export const TEMPLATES = ['repo_health', 'release_prep', 'recurring_review', 'maintenance'] as const
export type Template = (typeof TEMPLATES)[number]
const SCHEDULES: Record<Template, string> = {
  repo_health: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', release_prep: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=14;BYMINUTE=0',
  recurring_review: 'FREQ=DAILY;BYHOUR=17;BYMINUTE=0', maintenance: 'FREQ=HOURLY;BYMINUTE=0'
}

/** A new automation of a workspace, empty or from a template. */
export const newDraft = (workspace: string, agent: AutomationDraft['agent'], template?: Template): AutomationDraft => ({
  name: template ? t(`automations.tpl.${template}.name`) : '', prompt: template ? t(`automations.tpl.${template}.prompt`) : '', agent, model: '', workspace, target: null, workspace_mode: 'existing',
  schedule: template ? SCHEDULES[template] : SCHEDULES.repo_health, timezone: '', enabled: true, missed_run_grace_minutes: 240, precheck: null, reuse_session: false, extra_args: ''
})

/** What can be changed of one. */
export function draftOf({ id: _id, pace: _pace, next: _next, last: _last, open: _open, ...draft }: AutomationInfo): AutomationDraft {
  return draft
}
