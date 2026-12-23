import type { AgentKind } from '../core/providers'
import type { SessionKey } from './session'

/** A conversation an agent keeps on this computer, whether Cosmo started it or not. */
export interface OldSession {
  /** Its file: what it is called by here. */
  path: string
  agent: AgentKind
  /** The agent's own id for it. */
  id: string
  title: string
  /** Its folder as it is written for people. */
  folder: string
  /** The open workspace its folder is in. */
  root: string | null
  branch: string | null
  model: string | null
  first: string
  /** Empty when it is the first one. */
  last: string
  /** Unix seconds. */
  updated: number
  subagents: number
  /** The command that goes on with it in a terminal. */
  command: string
  /** The session of an open workspace that has it already. */
  open: SessionKey | null
  /** Its folder is not there any more, so it cannot go on. */
  gone: boolean
  /** Where a search found its words, and in how many messages. */
  found: { text: string; user: boolean; count: number } | null
}
