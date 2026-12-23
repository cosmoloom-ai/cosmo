import type { AttemptView, MissionBrief, MissionView, PlanProblem, StepView } from '../../../shared/missions'
import type { Status } from '../../kit/status'
import { t } from '../../lib/i18n'

/** What the lists, the page and the menus say of a mission. */

type Brief = Pick<MissionBrief, 'state' | 'planning' | 'done' | 'total' | 'asks'>

const counted = (key: string, n: number): string => (n === 1 ? t(`${key}_one`) : t(key, { n }))

/** Under its title in a list: what it waits for, else how far it is. */
export function missionSaying({ state, planning, done, total, asks }: Brief): string {
  if (planning) return t('missions.now.planning')
  if (asks) return t(`missions.now.${asks.kind}`, { step: asks.step ?? '' })
  if (state === 'running' || state === 'paused') return [state === 'paused' && t('missions.state.paused'), t('missions.of', { done, total })].filter(Boolean).join(' · ')
  return state === 'done' ? t('missions.now.done') : t(`missions.state.${state}`)
}

/** Beside the title of its page. */
export function stateText({ state, planning, steps }: MissionView): string {
  if (planning) return t('missions.state.planning')
  if (state === 'running') return t('missions.of', { done: steps.filter((step) => step.state === 'done').length, total: steps.filter((step) => step.state !== 'dropped').length })
  return t(`missions.state.${state}`)
}

const STEP_STATUS: Record<StepView['state'], Status> = {
  waiting: 'idle', ready: 'idle', working: 'working', checking: 'working', reviewing: 'working', merging: 'working', choose: 'waiting', stuck: 'waiting', done: 'done', dropped: 'idle'
}
export const stepStatus = (step: StepView): Status => STEP_STATUS[step.state]

/** Where a step is, in words. */
export function stepText(step: StepView, steps: readonly StepView[]): string {
  if (step.state === 'waiting') return t('missions.step.waiting', { steps: step.needs.map((need) => titleOf(steps, need)).join(', ') })
  if (step.state === 'working' && step.attempts.some(({ phase, fixes }) => phase === 'working' && fixes > 0)) return t('missions.step.back')
  return t(`missions.step.${step.state}`)
}

export const titleOf = (steps: readonly StepView[], id: string): string => steps.find((step) => step.id === id)?.title || id

export function problemText({ kind, steps: about, detail = '' }: PlanProblem, steps: readonly StepView[]): string {
  return t(`missions.problem.${kind}`, { steps: about.map((id) => titleOf(steps, id)).join(', '), detail })
}

/** The first words of a report, without the marks of its layout. */
export const firstLine = (text: string): string => text.trim().split('\n').find((line) => /\p{L}/u.test(line))?.replace(/^[#>*\s-]+|\*\*|`/g, '') ?? ''

export const hasFailed = ({ results }: AttemptView): boolean => results.some(({ ok }) => !ok)

/** `3 checks passed`, or how many did not; empty when there were none. */
export function checksText({ results }: AttemptView): string {
  const failed = results.filter(({ ok }) => !ok).length
  if (failed) return counted('missions.checks_failed', failed)
  return results.length ? counted('missions.checks_passed', results.length) : ''
}

/** How many agents begin at once when the user says yes. */
export function firstAgents({ steps, limits }: MissionView): number {
  return Math.max(1, Math.min(limits.parallel, steps.filter(({ wave }) => wave === 0).reduce((n, { seats }) => n + Math.max(1, seats.length), 0)))
}
