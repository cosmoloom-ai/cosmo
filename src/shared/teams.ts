import type { AgentKind, Effort } from '../core/providers'

/** Someone in a team. */
export interface Member {
  /** What the lead calls it when it hands work over. */
  role: string
  /** What it takes care of: the lead divides the work by it, and the member begins with it. */
  does: string
  /** null: the same agent, model and effort as the lead. */
  seat: MemberSeat | null
  /** It only looks and says what it found. */
  looks: boolean
  /** Always in a git worktree of its own. Otherwise the lead decides. */
  worktree: boolean
  /** Tokens it may use for one piece of work; 0: as the settings say. */
  max_tokens: number
}

export interface MemberSeat {
  agent: AgentKind
  model: string
  effort: Effort
}

/** Whom a task can be divided among. Its lead is the agent the task was given to; members start when it hands them something. */
export interface Team {
  id: string
  name: string
  /** Members that work at the same time. */
  at_once: number
  /** How many times work goes back to a member after somebody looked at it. */
  rounds: number
  members: Member[]
}

/** In place of a team's id: divided among agents like the lead, without roles. */
export const ANYONE = 'any'

/** The limits to choose from. */
export const TOKEN_LIMITS = [250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000]

export const MOST_AT_ONCE = 8
export const MOST_ROUNDS = 5

/** A team to start from. Its texts are `team.tpl.<id>`, `team.tpl.<id>.hint` and, for what a member does, `team.tpl.<id>.<role>`. */
export interface TeamTemplate {
  id: string
  members: { role: string; looks?: boolean }[]
}

export const TEMPLATES: readonly TeamTemplate[] = [
  { id: 'full_stack', members: [{ role: 'backend' }, { role: 'frontend' }, { role: 'tests' }] },
  { id: 'ui', members: [{ role: 'interface' }, { role: 'styles' }, { role: 'check', looks: true }] },
  { id: 'game', members: [{ role: 'gameplay' }, { role: 'world' }, { role: 'interface' }] },
  { id: 'bug', members: [{ role: 'cause', looks: true }, { role: 'tests' }] },
  { id: 'review', members: [{ role: 'correctness', looks: true }, { role: 'security', looks: true }, { role: 'simplicity', looks: true }] }
]
