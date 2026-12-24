import { AgentKind, Effort, Permission } from './providers'
import { fields, str } from './util/fields'

/** Which agent a session runs, and how. */
export interface Seat {
  agent: AgentKind
  model: string
  effort: Effort
  permission: Permission
}

export const Seat = {
  /** The agent's own settings unless the user picks something. */
  default: (): Seat => ({ agent: 'claude_code', model: 'default', effort: 'default', permission: 'cli' }),

  /** An effort or permission from a newer Cosmo reads as the default: the agent's own settings, never more. */
  from(raw: unknown): Seat {
    const f = fields(raw)
    return { agent: AgentKind.from(f.agent), model: str(f.model, 'default'), effort: Effort.from(f.effort), permission: Permission.from(f.permission) }
  }
}
