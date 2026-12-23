import type { AgentKind } from '../core/providers'

/** A ready-made crew to start from; its texts are `crewtpl.<id>` and `crewtpl.<id>.desc`. */
export interface CrewTemplate {
  id: string
  /** Of its seats, the leader first, as they are on this computer. */
  agents: AgentKind[]
}
