import type { SoundKind } from './settings'

/** `info`: what `cosmo notification show` or Cosmo itself says. */
export type NoticeKind = 'needs_you' | 'finished' | 'failed' | 'info'

/** Something the user was, or would have been, told. */
export interface Notice {
  id: string
  /** Unix seconds. */
  at: number
  kind: NoticeKind
  /** The session it is about, or what a plain notice says. */
  title: string
  /** What the agent asks, what it said last or why it failed; may be empty. */
  text: string
  agent: string | null
  /** Where it leads: a workspace, and a session in it. */
  root: string | null
  run_id: string | null
  unread: boolean
}

/** What the window does about notices, one after the other. */
export type NoticeUpdate = { kind: 'show'; notice: Notice } | { kind: 'drop'; id: string } | { kind: 'ring'; sound: SoundKind }

/** How long a notice stays in the corner: longer when somebody waits for the user. */
export const STAY_MS: Record<NoticeKind, number> = { needs_you: 8000, failed: 8000, finished: 5000, info: 5000 }
/** At most so many of them at once. */
export const MOST_SHOWN = 3
