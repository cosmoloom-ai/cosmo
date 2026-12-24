import type { AgentKind } from '../core/providers'
import type { RateLimits } from '../core/session/limits'

/** An agent's limits as it said them last. */
export interface AgentLimits extends Omit<RateLimits, 'provider'> {
  agent: AgentKind
}

/** What the foot of the sidebar says about the agents' accounts. */
export interface UsageNow {
  /** The tightest first. */
  limits: AgentLimits[]
  /** Tokens used since midnight, by agent. */
  today: { agent: string; tokens: number }[]
}
