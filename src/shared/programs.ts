import type { AgentKind } from '../core/providers'
import type { WorkStatus } from './work'

/** An agent's session or a terminal, as a list of what runs names it. */
export interface Owner {
  kind: 'session' | 'terminal'
  /** Its workspace; `''` for a floating terminal. */
  root: string
  id: string
  /** The session's title, or what the terminal is called; empty for one without a name. */
  title: string
  /** Of a terminal: "Terminal 2". */
  n: number | null
  agent: AgentKind | null
  status: WorkStatus | null
}
