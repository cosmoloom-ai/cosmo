import type { RunInfo } from '../core/orchestrator'
import type { AgentKind } from '../core/providers/types'
import type { ChatEntry, ChatSource, ContextUsage } from '../core/session'

/** A session, by its workspace and its id there. */
export interface SessionKey {
  root: string
  id: string
}

/** Whether the session may be able to go on in its agent's terminal, or out of it, now. The orchestrator knows for sure. */
export function canSwitchNow({ can, connected, starting, state }: Pick<RunInfo, 'can' | 'connected' | 'starting' | 'state'>): boolean {
  if (!can.switch || state === 'queued') return false
  // A terminal can stand at a question of its own, as whether the folder is trusted.
  return connected ? !starting && !['working', 'waiting', 'waiting_on_agent'].includes(state) : starting || !['working', 'waiting_on_agent'].includes(state)
}

/** An agent that runs and can be sent a message. */
export interface Receiver extends SessionKey {
  title: string
  agent: AgentKind
  /** For an answer or a permission: it gets the message after that. */
  waits: boolean
}

/** Whom a message to several agents reaches: those that run in a project, or in one of its crews. */
export interface Receivers {
  root: string
  project: string
  /** Null: the whole project. */
  crew: string | null
  name: string
  agents: Receiver[]
}

/** A session's chat in the window. */
export interface ChatState {
  revision: number
  entries: ChatEntry[]
  source: ChatSource
  /** Messages the agent has not received yet, and their ids in the same order. */
  queued: string[]
  queued_ids: number[]
  /** A turn failed: the queue waits for Resume. */
  queue_paused: boolean
  usage: ContextUsage | null
}

/** What a chat can do besides going on, and whose sign-in its agent uses. */
export interface ChatAbout {
  /** Go on beside itself, from any answer. */
  fork: boolean
  rewind: boolean
  /** null: the agent's usual one. */
  account: string | null
  /** Its folder is in a git repository, so that there are changes to show. */
  repository: boolean
}

/** A helper an agent started by itself, by the tool call that did it. */
export interface SubagentKey extends SessionKey {
  tool: string
}
export interface SubagentState {
  title: string
  type: string
  model: string | null
  entries: ChatEntry[]
}
