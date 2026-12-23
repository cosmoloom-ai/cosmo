import { Seat } from '../crew'
import { newId, now, slug } from '../model'
import type { Tokens } from '../session/usage_ledger'
import { bool, fields, list, num, oneOf, optNum, optStr, str, strs } from '../util/fields'

/**
 * A mission: one goal, split into steps that several agents carry out. Cosmo keeps the books, not an agent: which step may start, who
 * works on it, whether its checks pass, what comes back for a fix, and in which order the work is merged into the mission's branch.
 * Nothing reaches the user's own branch by itself.
 */
export interface Mission {
  id: string
  title: string
  goal: string
  /** The branch it starts from, and the one its steps are merged into. */
  base: string
  branch: string
  /** The worktree of its branch, once it has begun. */
  place: string | null
  state: MissionState
  /** Who does the steps that name nobody. */
  seat: Seat
  review: Review
  /** Who looks at a step's work when `review` is `agent` or `large`. */
  reviewer: Seat | null
  limits: Limits
  /** In the order the plan lists them. */
  steps: Step[]
  /** The session that wrote the plan, and what it used. */
  planner: string | null
  plan_tokens: Tokens
  /** Why it paused by itself, or why there is no plan. */
  trouble: string | null
  /** When what it made was brought into the branch it came from. */
  delivered: number | null
  created: number
  updated: number
}

const STATES = ['plan', 'running', 'paused', 'done', 'stopped'] as const
/** `plan`: waits for the user's yes to its plan. */
export type MissionState = (typeof STATES)[number]

export const REVIEWS = ['user', 'agent', 'large', 'none'] as const
/** Who has to accept a step's work, after its checks passed and before it is merged. `large`: an agent, when much was changed. */
export type Review = (typeof REVIEWS)[number]

export interface Limits {
  /** Agents at work at the same time. */
  parallel: number
  /** How often a step is begun anew before the user is asked. */
  rounds: number
  /** How often an attempt gets its work back to fix it. */
  fixes: number
  /** Tokens for the whole mission; then it pauses and asks. null: no limit. */
  tokens: number | null
}

export interface Step {
  id: string
  title: string
  /** What to do and when it is done; the agent sees it word for word. Empty in a plan of one step: the goal says it. */
  brief: string
  /** Steps whose work it builds on. */
  needs: string[]
  /** Files and folders it changes (`src/cart`, `src/api/**`). Two steps with a path in common never run at the same time. */
  owns: string[]
  /** Who does it. More than one: a race, each on its own, and the user picks the better result. */
  seats: Seat[]
  /** Command lines that have to succeed in its worktree. */
  checks: string[]
  attempts: Attempt[]
  /** Rounds the user allowed on top of the limit. */
  granted: number
  /** What went wrong before, and what the user said about it: the next attempt is told. */
  notes: string[]
  /** The user goes on without it. */
  dropped: boolean
}

const PHASES = ['working', 'checking', 'reviewing', 'passed', 'merging', 'merged', 'failed', 'lost'] as const
/** `passed`: its checks passed and the user has the next word. `lost`: another attempt was picked, or the step was dropped. */
export type Phase = (typeof PHASES)[number]

/** One agent's try at a step, in a worktree of its own. */
export interface Attempt {
  id: string
  round: number
  seat: Seat
  phase: Phase
  /** Its agent session, and the present reviewer's; null until started. */
  run: string | null
  review_run: string | null
  /** Every session that worked on it, reviewers of earlier rounds too. */
  runs: string[]
  cwd: string | null
  branch: string | null
  /** Whoever wrote the plan does it, in the same session: it knows the project already. */
  by_planner: boolean
  /** What the agent is to be told next. */
  message: string | null
  /** How often its agent was reminded to report since it was last told something. */
  reminded: number
  fixes: number
  /** What the agent said when it was done. */
  report: string
  results: CheckResult[]
  /** Lines of code it changed, when somebody asked. */
  size: number | null
  /** What its agent and its reviewer used so far. */
  tokens: Tokens
  /** Why it failed. */
  why: string | null
  /** Its session was closed after it ended. */
  closed: boolean
  started: number
  ended: number | null
}

export interface CheckResult {
  command: string
  ok: boolean
  /** The end of what it printed. */
  output: string
}

export const Limits = {
  default: (): Limits => ({ parallel: 3, rounds: 2, fixes: 2, tokens: null }),
  from(raw: unknown): Limits {
    const f = fields(raw)
    const atLeast = (least: number, value: unknown, fallback: number): number => Math.max(least, Math.floor(num(value, fallback)))
    return { parallel: atLeast(1, f.parallel, 3), rounds: atLeast(1, f.rounds, 2), fixes: atLeast(0, f.fixes, 2), tokens: optNum(f.tokens) }
  }
}

const CheckResult = {
  from(raw: unknown): CheckResult {
    const f = fields(raw)
    return { command: str(f.command, ''), ok: bool(f.ok, false), output: str(f.output, '') }
  }
}

export const noTokens = (): Tokens => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 })

function tokensFrom(raw: unknown): Tokens {
  const f = fields(raw)
  return { input: num(f.input, 0), output: num(f.output, 0), cache_read: num(f.cache_read, 0), cache_write: num(f.cache_write, 0) }
}

export const Attempt = {
  new_: (round: number, seat: Seat): Attempt => ({
    id: newId('a'),
    round,
    seat,
    phase: 'working',
    run: null,
    review_run: null,
    runs: [],
    cwd: null,
    branch: null,
    by_planner: false,
    message: null,
    reminded: 0,
    fixes: 0,
    report: '',
    results: [],
    size: null,
    tokens: noTokens(),
    why: null,
    closed: false,
    started: now(),
    ended: null
  }),

  from(raw: unknown): Attempt {
    const f = fields(raw)
    return {
      id: str(f.id),
      round: num(f.round, 1),
      seat: Seat.from(f.seat),
      phase: oneOf(f.phase, PHASES),
      run: optStr(f.run),
      review_run: optStr(f.review_run),
      runs: strs(f.runs),
      cwd: optStr(f.cwd),
      branch: optStr(f.branch),
      by_planner: bool(f.by_planner, false),
      message: optStr(f.message),
      reminded: num(f.reminded, 0),
      fixes: num(f.fixes, 0),
      report: str(f.report, ''),
      results: list(f.results, CheckResult.from),
      size: optNum(f.size),
      tokens: tokensFrom(f.tokens),
      why: optStr(f.why),
      closed: bool(f.closed, false),
      started: num(f.started, 0),
      ended: optNum(f.ended)
    }
  }
}

export const Step = {
  /** Also reads the steps of a plan an agent wrote: only what is to be done has to be there. */
  from(raw: unknown): Step {
    const f = fields(raw)
    return {
      id: str(f.id, '').trim(),
      title: str(f.title, '').trim(),
      brief: str(f.brief, ''),
      needs: strs(f.needs),
      owns: strs(f.owns),
      seats: list(f.seats, Seat.from),
      checks: strs(f.checks).filter((line) => line.trim()),
      attempts: list(f.attempts, Attempt.from),
      granted: num(f.granted, 0),
      notes: strs(f.notes),
      dropped: bool(f.dropped, false)
    }
  }
}

export const Mission = {
  new_(title: string, goal: string, base: string): Mission {
    const time = now()
    const id = newId('m')
    return {
      id,
      title,
      goal,
      base,
      branch: `cosmo/${slug(title)}`,
      place: null,
      state: 'plan',
      seat: Seat.default(),
      review: 'user',
      reviewer: null,
      limits: Limits.default(),
      steps: [],
      planner: null,
      plan_tokens: noTokens(),
      trouble: null,
      delivered: null,
      created: time,
      updated: time
    }
  },

  from(raw: unknown): Mission {
    const f = fields(raw)
    return {
      id: str(f.id),
      title: str(f.title, ''),
      goal: str(f.goal, ''),
      base: str(f.base, ''),
      branch: str(f.branch, ''),
      place: optStr(f.place),
      // A state of a newer Cosmo: nothing starts by itself.
      state: oneOf(f.state, STATES, 'paused'),
      seat: Seat.from(f.seat),
      review: oneOf(f.review, REVIEWS, 'user'),
      reviewer: f.reviewer ? Seat.from(f.reviewer) : null,
      limits: Limits.from(f.limits),
      steps: list(f.steps, Step.from),
      planner: optStr(f.planner),
      plan_tokens: tokensFrom(f.plan_tokens),
      trouble: optStr(f.trouble),
      delivered: optNum(f.delivered),
      created: num(f.created, 0),
      updated: num(f.updated, 0)
    }
  }
}
