import type { PlanJob, PlanPart, PlanReview, PlanState } from '../../../../shared/plan'

/** Where a part of the way stands. `turn`: an agent did it and the user has not looked at it yet, or it asks something. */
export type Mark = 'open' | 'working' | 'failed' | 'turn' | 'stale' | 'done'

export interface Stop {
  part: PlanPart
  mark: Mark
  job: PlanJob | null
  review: PlanReview | null
}

/** The parts of the way that are in this plan, in its order, and where each stands. */
export function wayOf(state: PlanState, jobs: readonly PlanJob[], reviews: readonly PlanReview[]): Stop[] {
  const parts: PlanPart[] = ['manifest', 'intent', 'requirements', ...state.steps.filter(({ on }) => on).map(({ id }) => id), 'tasks']
  return parts.map((part) => stopOf(state, part, jobs, reviews))
}

export function stopOf(state: PlanState, part: PlanPart, jobs: readonly PlanJob[], reviews: readonly PlanReview[]): Stop {
  const job = jobs.find((one) => one.part === part) ?? null
  const review = reviews.find((one) => one.part === part) ?? null
  const asks = part === 'intent' && state.interview.questions.length > 0
  const mark: Mark = job ? (job.state === 'failed' ? 'failed' : 'working') : review || asks ? 'turn' : restOf(state, part)
  return { part, mark, job, review }
}

function restOf(state: PlanState, part: PlanPart): Mark {
  const { tasks, fresh } = state
  if (part === 'manifest') return state.rules === null ? 'open' : 'done'
  if (part === 'intent') return state.intent.trim() ? 'done' : 'open'
  if (part === 'requirements') return !state.requirements.length ? 'open' : fresh.requirements === 'update' ? 'stale' : 'done'
  if (part === 'tasks') {
    if (!tasks.todo && !tasks.doing && !tasks.review && !tasks.done) return 'open'
    return state.uncovered.length || fresh.tasks === 'update' ? 'stale' : 'done'
  }
  const step = state.steps.find(({ id }) => id === part)!
  return step.fresh === 'new' ? 'open' : step.fresh === 'update' ? 'stale' : 'done'
}

/** The part to go on with; null: agents work on it, or everything is done. The rules are never in the way. */
export function nextOf(way: readonly Stop[], state: PlanState): PlanPart | null {
  const on = way.filter(({ part }) => part !== 'manifest')
  const of = (mark: Mark): Stop | undefined => on.find((stop) => stop.mark === mark)
  const first = of('turn') ?? of('failed')
  if (first) return first.part
  // While an agent writes a part, what builds on it waits.
  if (of('working')) return null
  const next = on.find(({ mark }) => mark === 'open' || mark === 'stale')
  if (next) return next.part
  return state.tasks.todo > 0 ? 'tasks' : null
}
