import type { PlanJob, PlanPart, PlanReview, PlanState } from '../../../../shared/plan'
import type { IconName } from '../../../kit/icon'
import { ago, t } from '../../../lib/i18n'
import type { Stop } from './way'

export const PART_ICONS: Record<PlanPart, IconName> = {
  manifest: 'scroll-text', intent: 'lightbulb', requirements: 'list-checks', architecture: 'workflow', database: 'database', api: 'braces', ui_design: 'panels-top-left', documents: 'file-text', tasks: 'square-check-big'
}

const NAMES: Record<PlanPart, string> = {
  manifest: 'project.manifest', intent: 'flow.step_intent', requirements: 'flow.step_reqs', architecture: 'step.architecture', database: 'step.database', api: 'step.api', ui_design: 'step.ui', documents: 'step.docs', tasks: 'flow.step_tasks'
}
export const partName = (part: PlanPart): string => t(NAMES[part])
export const stepHint = (part: PlanPart): string => t(`${NAMES[part]}.desc`)

export const counted = (key: string, n: number): string => (n === 1 ? t(`${key}_one`) : t(key, { n }))

const DOES: Record<PlanJob['does'], string> = {
  questions: 'plan.asking', intent: 'plan.writing_intent', requirements: 'plan.writing_reqs', tasks: 'plan.writing_tasks', step: 'plan.designing', analyse: 'plan.analysing'
}

/** What an agent is doing for a part. */
export function jobText({ does, state, items }: PlanJob, agent: string): string {
  if (state === 'queued') return t('plan.queued')
  const at = items.findIndex((item) => item.state === 'working')
  return at < 0 ? t(DOES[does], { agent }) : t('plan.making_nth', { what: items[at]!.title, n: at + 1, total: items.length })
}

/** What an agent made of a part, for the user to look at. */
export function reviewText({ part, before, added, changed, removed, made }: PlanReview): string {
  if (part === 'intent') return t(before === null ? 'plan.wrote_new' : 'plan.wrote_again')
  if (made.length) return counted('plan.made', made.length)
  const says = [added.length && t('plan.n_new', { n: added.length }), changed.length && t('plan.n_changed', { n: changed.length }), removed.length && t('plan.n_removed', { n: removed.length })].filter(Boolean)
  return says.length ? says.join(', ') : t('plan.nothing_new')
}

/** What stands beside the name of a part. */
export function restText({ part, mark }: Stop, state: PlanState): string {
  const { tasks, requirements, uncovered, platforms, rules } = state
  switch (part) {
    case 'manifest': {
      if (rules === null) return t('plan.no_rules')
      return [...platforms.map((platform) => t(`preset.${platform}`)), counted('plan.rules', rules)].join(' · ')
    }
    case 'intent': return state.intent.split('\n').map((line) => line.replace(/^[#>*\s-]+/, '').trim()).find(Boolean) ?? t('plan.intent_open')
    case 'requirements': {
      if (!requirements.length) return t('plan.requirements_open')
      return mark === 'stale' ? t('plan.stale_requirements') : counted('plan.requirements', requirements.length)
    }
    case 'tasks': {
      const all = tasks.todo + tasks.doing + tasks.review + tasks.done
      if (!all) return t('plan.tasks_open')
      return uncovered.length ? counted('plan.uncovered', uncovered.length) : t('plan.tasks_done', { n: tasks.done, total: all })
    }
    default: {
      const step = state.steps.find(({ id }) => id === part)!
      if (step.fresh === 'new') return t('plan.not_run')
      return step.fresh === 'update' ? t('plan.stale_step') : t('plan.made_ago', { ago: ago(step.ran_at) })
    }
  }
}
