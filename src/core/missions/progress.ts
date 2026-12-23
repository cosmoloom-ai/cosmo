import { t } from '../i18n'
import { now } from '../model'
import { Attempt, type CheckResult, type Mission, noTokens, type Phase, type Step } from './mission'
import { problems, sharedPath, urgency } from './plan'

/**
 * How a mission moves. `advance` says what should be going on now; the other functions put down what happened. They only change the
 * mission, so all of it can be tested without an agent, and after a restart `advance` simply says again what is still to be done.
 */

/** Where a step is. `waiting` for other steps, `choose` and `stuck` for the user. */
export type StepState = 'waiting' | 'ready' | 'working' | 'checking' | 'reviewing' | 'choose' | 'merging' | 'done' | 'stuck' | 'dropped'

/** Something Cosmo has to do for an attempt. Doing it twice must not hurt: it is asked for until its result is put down. */
export interface Action {
  do: 'start' | 'tell' | 'check' | 'review' | 'merge' | 'close'
  step: Step
  attempt: Attempt
}

const ENDED: ReadonlySet<Phase> = new Set(['merged', 'failed', 'lost'])

/** The attempts of the round that counts. */
export function currentRound(step: Step): Attempt[] {
  const last = Math.max(0, ...step.attempts.map((attempt) => attempt.round))
  return step.attempts.filter((attempt) => attempt.round === last)
}

export function stateOf(mission: Mission, step: Step): StepState {
  if (step.dropped) return 'dropped'
  const round = currentRound(step)
  const has = (phase: Phase): boolean => round.some((attempt) => attempt.phase === phase)
  if (has('merged')) return 'done'
  for (const phase of ['merging', 'working', 'checking', 'reviewing'] as const) if (has(phase)) return phase
  if (has('passed')) return 'choose'
  if (round.length > 0 && round[0]!.round >= mission.limits.rounds + step.granted) return 'stuck'
  return step.needs.every((id) => isOver(mission, id)) ? 'ready' : 'waiting'
}

/** A dropped step holds nobody up: the user decided to go on without it. */
function isOver(mission: Mission, id: string): boolean {
  const step = mission.steps.find((other) => other.id === id)
  return !step || step.dropped || step.attempts.some((attempt) => attempt.phase === 'merged')
}

/** Begins the steps that can begin, and says what is to be done now. */
export function advance(mission: Mission): Action[] {
  const actions: Action[] = []
  const all = everyAttempt(mission)
  // What ended is closed even while the mission is paused.
  for (const { step, attempt } of all) if (ENDED.has(attempt.phase) && !attempt.closed) actions.push({ do: 'close', step, attempt })
  if (mission.state !== 'running') return actions

  if (mission.steps.every((step) => isOver(mission, step.id))) {
    mission.state = 'done'
    return actions
  }
  if (isOverBudget(mission)) {
    // What runs may finish its turn; nothing new is begun or sent.
    pause(mission, null)
    return actions
  }
  begin(mission)
  for (const step of mission.steps) {
    for (const attempt of step.attempts) {
      const action = due(attempt)
      if (action) actions.push({ do: action, step, attempt })
    }
  }
  // One at a time, so that each is merged onto what the one before it left.
  const merging = everyAttempt(mission).find(({ attempt }) => attempt.phase === 'merging')
  if (merging) actions.push({ do: 'merge', ...merging })
  return actions
}

const everyAttempt = (mission: Mission): { step: Step; attempt: Attempt }[] =>
  mission.steps.flatMap((step) => step.attempts.map((attempt) => ({ step, attempt })))

function due(attempt: Attempt): Action['do'] | null {
  if (attempt.phase === 'working') return attempt.run === null ? 'start' : attempt.message === null ? null : 'tell'
  if (attempt.phase === 'checking') return 'check'
  return attempt.phase === 'reviewing' && attempt.review_run === null ? 'review' : null
}

/** New attempts for the steps that are ready: those with most steps behind them first, as many as the limit and their files allow. */
function begin(mission: Mission): void {
  const behind = urgency(mission.steps)
  const ready = mission.steps.filter((step) => stateOf(mission, step) === 'ready').sort((a, b) => behind.get(b.id)! - behind.get(a.id)!)
  for (const step of ready) {
    const open = mission.steps.filter((other) => other !== step && currentRound(other).some((attempt) => !ENDED.has(attempt.phase)))
    if (open.some((other) => sharedPath(step.owns, other.owns) !== null)) continue
    const busy = open.flatMap(currentRound).filter((attempt) => attempt.phase === 'working' || attempt.phase === 'reviewing').length
    const seats = step.seats.length > 0 ? step.seats : [mission.seat]
    // A race with more agents than the limit has the place to itself.
    if (busy > 0 && busy + seats.length > mission.limits.parallel) continue
    const round = (currentRound(step)[0]?.round ?? 0) + 1
    // Who wrote the plan has read the project: it takes the first step itself. Another agent would read all of it again.
    const isFirst = mission.planner !== null && seats.length === 1 && everyAttempt(mission).length === 0
    step.attempts.push(...seats.map((seat) => ({ ...Attempt.new_(round, seat), by_planner: isFirst })))
  }
}

// ---- what happened ----------------------------------------------------------------

/** The step and attempt an agent session works for, as its worker or its reviewer. */
export function ofRun(mission: Mission, run: string): { step: Step; attempt: Attempt; reviews: boolean } | null {
  const found = everyAttempt(mission).find(({ attempt }) => attempt.run === run || attempt.review_run === run)
  return found ? { ...found, reviews: found.attempt.review_run === run } : null
}

export function started(attempt: Attempt, run: string): void {
  Object.assign(attempt, { run, started: now() })
  attempt.runs.push(run)
}

/** The session that wrote the plan goes on with a step, where it is. What it used so far counts for the step from now on. */
export function takenOn(mission: Mission, attempt: Attempt, { id, cwd, branch }: { id: string; cwd: string; branch: string | null }, message: string): void {
  started(attempt, id)
  placed(attempt, cwd, branch)
  attempt.message = message
  mission.plan_tokens = noTokens()
}

/** Where it works: known once its worktree is made. */
export function placed(attempt: Attempt, cwd: string, branch: string | null): void {
  Object.assign(attempt, { cwd, branch })
}

/** Its message is on the way. */
export function told(attempt: Attempt): void {
  Object.assign(attempt, { message: null, reminded: 0 })
}

/** Reminders before an agent that says nothing has failed. */
const REMINDERS = 2

/** Its turn is over and it did not report. That is a question to it, not an answer; an agent that stays silent has failed. */
export function silent(step: Step, attempt: Attempt, reviews: boolean): 'remind' | 'gone' {
  if (attempt.reminded < REMINDERS) {
    attempt.reminded++
    return 'remind'
  }
  exited(step, attempt, reviews, 'The agent stopped without a report.')
  return 'gone'
}

/**
 * Cosmo or the computer went down while its agent worked. That is nobody's failure: the conversation goes on where it can (`resumes`), else a
 * new one begins in the same folder; a review begins anew.
 */
export function interrupted(attempt: Attempt, reviews: boolean, resumes: boolean, message: string): void {
  if (reviews) attempt.review_run = null
  else if (resumes) attempt.message = message
  else attempt.run = null
}

export function reviewing(attempt: Attempt, run: string): void {
  Object.assign(attempt, { review_run: run, reminded: 0 })
  attempt.runs.push(run)
}

/** The agent said that it is done, or that it cannot do it. A late word about something that went on without it changes nothing. */
export function reported(step: Step, attempt: Attempt, ok: boolean, report: string): void {
  if (attempt.phase !== 'working') return
  attempt.report = report
  if (!ok) return fail(step, attempt, report.trim() || 'The agent could not do it.')
  // Also without a check of its own: that there is any work at all has to be seen.
  Object.assign(attempt, { phase: 'checking', message: null })
}

/** Its agent is gone. Without a report nobody knows what it left behind: that is a failure, never a success. */
export function exited(step: Step, attempt: Attempt, reviews: boolean, why = 'The agent ended without a report.'): void {
  if (!reviews && attempt.phase === 'working') fail(step, attempt, why)
  // No verdict: the user has a look instead.
  if (reviews && attempt.phase === 'reviewing') attempt.phase = 'passed'
}

export function checked(mission: Mission, step: Step, attempt: Attempt, results: CheckResult[], size: number | null = null): void {
  if (attempt.phase !== 'checking') return
  // Sent back for one line it is still the large change it was.
  Object.assign(attempt, { results, size: size === null ? null : Math.max(size, attempt.size ?? 0) })
  const failed = results.filter((result) => !result.ok)
  if (failed.length === 0) return accept(mission, step, attempt)
  const shown = failed.map(({ command, output }) => `$ ${command}\n${output.trim()}`).join('\n\n')
  sendBack(mission, step, attempt, `These checks failed in your worktree. Fix the cause, not the check, and report again.\n\n${shown}`)
}

/** From this many changed lines of code a second pair of eyes is worth what it costs. */
const LARGE = 400

/** Its checks passed. In a race the user picks, whoever reviews. */
function accept(mission: Mission, step: Step, attempt: Attempt): void {
  const isRace = currentRound(step).length > 1
  const { review } = mission
  const byAgent = mission.reviewer !== null && (review === 'agent' || (review === 'large' && (attempt.size ?? LARGE) >= LARGE))
  attempt.review_run = null
  attempt.phase = isRace ? 'passed' : byAgent ? 'reviewing' : review === 'none' || (review === 'large' && mission.reviewer !== null) ? 'merging' : 'passed'
}

export function reviewed(mission: Mission, step: Step, attempt: Attempt, ok: boolean, notes: string): void {
  if (attempt.phase !== 'reviewing') return
  if (ok) attempt.phase = 'merging'
  else sendBack(mission, step, attempt, `The review found something to fix. Fix it and report again.\n\n${notes.trim()}`)
}

export function merged(attempt: Attempt): void {
  if (attempt.phase === 'merging') end(attempt, 'merged')
}

/** It did not fit on what is in the mission's branch by now: conflicts, or checks that fail there. */
export function notMerged(mission: Mission, step: Step, attempt: Attempt, why: string): void {
  if (attempt.phase !== 'merging') return
  sendBack(mission, step, attempt, `Your work does not fit on \`${mission.branch}\` as it is now. Merge that branch into yours, keep what both sides meant, and report again.\n\n${why.trim()}`)
}

/** The same agent fixes its own work, as often as the limit allows; then the attempt has failed. */
function sendBack(mission: Mission, step: Step, attempt: Attempt, message: string): void {
  if (attempt.fixes >= mission.limits.fixes) return fail(step, attempt, message)
  attempt.fixes++
  Object.assign(attempt, { phase: 'working', message, reminded: 0 })
}

function fail(step: Step, attempt: Attempt, why: string): void {
  attempt.why = why
  step.notes.push(why)
  end(attempt, 'failed')
}

function end(attempt: Attempt, phase: 'merged' | 'failed' | 'lost'): void {
  Object.assign(attempt, { phase, message: null, ended: now() })
}

// ---- what the user decides --------------------------------------------------------

/** Yes to the plan. Throws when it cannot start like this. */
export function approve(mission: Mission): void {
  if (mission.state !== 'plan') throw new Error(t('mission.begun'))
  const wrong = problems(mission).filter((problem) => problem.blocks)
  if (wrong.length > 0) throw new Error(`the plan is not ready: ${wrong.map((problem) => problem.kind).join(', ')}`)
  Object.assign(mission, { state: 'running', trouble: null })
}

/** Nothing new is begun or sent; what runs may finish its turn. `why`: what the user has to know, null when they asked for it. */
export function pause(mission: Mission, why: string | null): void {
  Object.assign(mission, { state: 'paused', trouble: why })
}

export function resume(mission: Mission): void {
  if (mission.state !== 'paused') throw new Error(t('mission.not_paused'))
  Object.assign(mission, { state: 'running', trouble: null })
}

/** Takes the work of `attempt`; the others of its race are out. */
export function choose(step: Step, attempt: Attempt): void {
  if (attempt.phase !== 'passed') throw new Error(t('mission.not_passed'))
  for (const other of currentRound(step)) if (other !== attempt && !ENDED.has(other.phase)) end(other, 'lost')
  attempt.phase = 'merging'
}

/** The user wants something changed: the same agent goes on. That is no failed fix, so it does not count against the limit. */
export function askForChanges(attempt: Attempt, note: string): void {
  if (attempt.phase !== 'passed') throw new Error(t('mission.not_passed'))
  Object.assign(attempt, { phase: 'working', message: note, reminded: 0 })
}

/** Another round for a stuck step, with what the user has to say about it, and by someone else if they like. */
export function retry(mission: Mission, step: Step, note = '', seats?: Step['seats']): void {
  if (stateOf(mission, step) !== 'stuck') throw new Error(t('mission.not_stuck'))
  step.granted++
  if (note.trim()) step.notes.push(note.trim())
  if (seats) step.seats = seats
}

/** Goes on without a step. */
export function drop(step: Step): void {
  step.dropped = true
  for (const attempt of step.attempts) if (!ENDED.has(attempt.phase)) end(attempt, 'lost')
}

/** Ends the mission; what was merged stays in its branch. */
export function stop(mission: Mission): void {
  mission.state = 'stopped'
  for (const { attempt } of everyAttempt(mission)) if (!ENDED.has(attempt.phase)) end(attempt, 'lost')
}

// ---- for the user to see ----------------------------------------------------------

const total = ({ input, output, cache_read, cache_write }: Attempt['tokens']): number => input + output + cache_read + cache_write
/** Every token the mission's agents used: the plan, failed attempts and lost races included. */
export const spent = (mission: Mission): number => everyAttempt(mission).reduce((sum, { attempt }) => sum + total(attempt.tokens), total(mission.plan_tokens))

export const isOverBudget = (mission: Mission): boolean => mission.limits.tokens !== null && spent(mission) >= mission.limits.tokens

export interface Question {
  kind: 'plan' | 'choose' | 'stuck' | 'budget' | 'trouble'
  step: Step | null
}

/** What waits for the user. */
export function questions(mission: Mission): Question[] {
  // Without steps its planner is still at it, was not asked yet, or came to nothing.
  if (mission.state === 'plan') return mission.steps.length > 0 ? [{ kind: 'plan', step: null }] : mission.trouble ? [{ kind: 'trouble', step: null }] : []
  if (mission.state === 'done' || mission.state === 'stopped') return []
  const paused: Question[] = mission.state !== 'paused' ? [] : isOverBudget(mission) ? [{ kind: 'budget', step: null }] : mission.trouble ? [{ kind: 'trouble', step: null }] : []
  const steps = mission.steps.flatMap((step): Question[] => {
    const state = stateOf(mission, step)
    return state === 'choose' || state === 'stuck' ? [{ kind: state, step }] : []
  })
  return [...paused, ...steps]
}
