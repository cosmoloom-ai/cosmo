import type { Seat } from '../core/crew'
import type { MissionState, Phase, Review } from '../core/missions/mission'
import type { Question, StepState } from '../core/missions/progress'
import type { AgentChoice } from './agents'

/** What the window shows of a mission: a goal that several agents reach step by step. */

export type { MissionState, Phase, Review, StepState }
export type QuestionKind = Question['kind']

export interface MissionKey {
  root: string
  id: string
}

export interface AttemptView {
  id: string
  round: number
  seat: Seat
  phase: Phase
  /** Its session, and the reviewer's, while they are there. */
  run: string | null
  review_run: string | null
  cwd: string | null
  branch: string | null
  fixes: number
  report: string
  results: { command: string; ok: boolean; output: string }[]
  tokens: number
  why: string | null
  started: number
  ended: number | null
}

export interface StepView {
  id: string
  title: string
  brief: string
  needs: string[]
  owns: string[]
  checks: string[]
  /** Who does it; empty: whoever does the mission. */
  seats: Seat[]
  state: StepState
  attempts: AttemptView[]
  /** How many steps have to be over before it can begin: those of one number can run side by side. */
  wave: number
}

export interface PlanProblem {
  kind: string
  blocks: boolean
  steps: string[]
  detail?: string
}

export interface MissionView extends MissionKey {
  title: string
  goal: string
  state: MissionState
  base: string
  branch: string
  /** The folder its branch is checked out in, once it has begun. */
  place: string | null
  /** Why it paused by itself, or why there is no plan. */
  trouble: string | null
  seat: Seat
  review: Review
  reviewer: Seat | null
  limits: { parallel: number; rounds: number; fixes: number; tokens: number | null }
  /** All tokens so far. */
  spent: number
  questions: { kind: QuestionKind; step: string | null }[]
  problems: PlanProblem[]
  steps: StepView[]
  /** The session that writes the plan, while it is there, and whether it is at it. */
  planner: string | null
  planning: boolean
  /** What it made was brought into the branch it came from. */
  delivered: boolean
}

/** What a list says of a mission. */
export interface MissionBrief {
  state: MissionState
  done: number
  total: number
  planning: boolean
  /** The first thing it waits for the user with, and the title of the step it is about. */
  asks: { kind: QuestionKind; step: string | null } | null
}

/** What the user can change before it begins. */
export interface MissionPatch {
  title?: string
  goal?: string
  who?: AgentChoice
  review?: Review
  reviewer?: AgentChoice | null
  parallel?: number
  tokens?: number | null
}

export interface StepPatch {
  title?: string
  brief?: string
  needs?: string[]
  owns?: string[]
  checks?: string[]
  /** Several race; none: whoever does the mission. */
  who?: AgentChoice[]
}
