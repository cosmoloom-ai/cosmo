import type { Interview, Need, Output, ProjectType, ReqKind, Priority, Requirement, Step } from '../core/pipeline'
import type { Platform } from '../core/manifest/platform'
import type { Fresh } from '../core/pipeline'
import type { AgentKind } from '../core/providers'
import type { AgentChoice } from './agents'

/** The parts of the way from an idea to running agents, in its order; the steps between requirements and tasks are the user's choice. */
export type PlanPart = 'manifest' | 'intent' | 'requirements' | Step | 'tasks'

/** What the overview shows of a workspace's plan. */
export interface PlanState {
  intent: string
  interview: Interview
  requirements: Requirement[]
  /** Ids of the requirements no task covers. */
  uncovered: string[]
  fresh: { requirements: Fresh; tasks: Fresh }
  steps: PlanStep[]
  /** The workspace's folders that are projects of their own; none when it is one project. */
  projects: { id: string; name: string }[]
  platforms: Platform[]
  /** What is built has a user interface to design. */
  ui: boolean
  /** Rules in force; null: no manifest. */
  rules: number | null
  /** There is code to read. */
  code: boolean
  /** There is, nobody planned anything yet, and the user did not say no. */
  offer: boolean
  tasks: Record<'todo' | 'doing' | 'review' | 'done', number>
}

export interface PlanStep {
  id: Step
  on: boolean
  fresh: Fresh
  /** Unix seconds; 0: it never ran. */
  ran_at: number
  /** What it can make: for the workspace, then for each project that has its own. */
  scopes: StepScope[]
}

export interface StepScope {
  /** null: the workspace. */
  project: string | null
  name: string
  /** What recommends its options; null where several projects have types of their own. */
  type: ProjectType | null
  options: StepOptionInfo[]
}

export interface StepOptionInfo {
  id: string
  /** Of its name; its description is at `<key>.desc`. */
  key: string
  need: Need
  picked: boolean
  output: Output | null
}

/** What an agent is asked to do for the plan. */
export type PlanAsk =
  | { do: 'questions' | 'intent' | 'requirements' | 'tasks' }
  /** `from_code`: describe the code there is instead of designing. */
  | { do: 'step'; step: Step; project: string | null; from_code: boolean }
  /** Read the code: the intent and the requirements, then these diagrams and screens. */
  | { do: 'analyse'; diagrams: { project: string | null; picks: string[] }[]; ui: string[] }

/** An agent at work on the plan. */
export interface PlanJob {
  id: string
  part: PlanPart
  does: PlanAsk['do']
  agent: AgentKind
  state: 'queued' | 'working' | 'failed'
  /** Unix seconds: when it started, or was asked. */
  since: number
  /** What it makes, one after the other; empty for a single text. */
  items: { title: string; state: 'queued' | 'working' | 'done' | 'failed'; error: string | null }[]
  error: string | null
}

/** What an agent made, for the user to look at: it is in place already, and can be taken back. */
export interface PlanReview {
  id: string
  part: PlanPart
  agent: AgentKind
  /** Unix seconds. */
  at: number
  /** What it said before; null: there was none. Only of the intent. */
  before: string | null
  /** Ids of requirements or tasks that are new. */
  added: string[]
  /** Requirements that say something else now, with what they said. */
  changed: Requirement[]
  removed: Requirement[]
  made: { title: string; output: Output | null; is_new: boolean }[]
  warnings: string[]
  /** Somebody changed it since: taking it back takes that with it. */
  touched: boolean
}

export interface RequirementChange {
  kind?: ReqKind
  priority?: Priority
  text?: string
  acceptance?: string
}

/** Who does it: the agent and its model; without one the default agent. */
export type PlanAgent = Pick<AgentChoice, 'agent' | 'model'> | null
