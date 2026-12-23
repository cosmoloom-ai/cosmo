import type { Ask } from './work'

/** What an agent wrote to the user. `decision`: a question that holds up a task of the plan. */
export type LetterKind = 'question' | 'approval' | 'permission' | 'decision' | 'report' | 'error'

/** One line of the Inbox. */
export interface Letter {
  root: string
  id: string
  kind: LetterKind
  /** It waits for an answer; reports and failures wait for nothing. */
  waits: boolean
  archived: boolean
  /** `Lead · Claude Code`. */
  from: string
  agent: string | null
  run_id: string | null
  title: string
  /** Unix seconds. */
  created: number
  reply: string | null
  /** The reply was yes or no. */
  verdict: boolean | null
}

export type InboxShow = 'open' | 'all' | 'archived'
export interface InboxQuery {
  show: InboxShow
  search: string
}
export interface Inbox {
  /** By workspace, in the sidebar's order; the newest first, what waits before all else. Those without any are left out. */
  groups: { root: string; letters: Letter[] }[]
  /** How many wait for an answer, whatever is shown. */
  waiting: number
  /** More were found than are shown. */
  more: number
}
export interface LetterText extends Letter {
  body: string
  /** What the user can answer; null when there is nothing (any more). */
  ask: Ask | null
}
