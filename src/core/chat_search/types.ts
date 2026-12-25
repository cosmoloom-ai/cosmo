import type { SessionKey } from '../../shared/session'
import type { AgentKind } from '../providers'
import type { Roots } from '../session/session_files'
import type { SessionSummary } from '../session/session_list'

/** Where conversations are: in the agents' own folders, and in these projects those that Cosmo keeps. */
export interface Places {
  roots: Roots
  projects: string[]
}

export interface Question {
  query: string
  agent?: AgentKind | null
  /** Unix seconds: only conversations written since then. */
  since?: number | null
  /** Only conversations that ran in this folder or below it. */
  folder?: string | null
  /** Most hits (0: 50). */
  limit?: number
}

/** A conversation with something in it that has all the words. */
export interface ChatHit {
  session: SessionSummary
  /** The session of Cosmo it is, when no record of its agent can be read. */
  kept: SessionKey | null
  /** The first match with what is around it, on one line. */
  snippet: string
  user: boolean
  /** How many turns match. */
  count: number
}

export interface Found {
  hits: ChatHit[]
  /** Conversations that were not read yet: what is in them is still missing. */
  left: number
}
