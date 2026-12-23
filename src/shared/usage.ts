import type { AgentLimits } from '../main/features/usage'

/** What the foot of the sidebar says about the agents' accounts. */
export interface UsageNow {
  /** The tightest first. */
  limits: AgentLimits[]
  /** Tokens used since midnight, by agent. */
  today: { agent: string; tokens: number }[]
}
