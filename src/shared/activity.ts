import type { PermissionState } from '../core/session'

/** What the log is narrowed to. */
export type ActivityShow = 'all' | 'talk' | 'work' | 'results'

/** One line of the log. */
export interface Deed {
  root: string
  /** Its place in the session, the same as long as the line is there. */
  seq: number
  run: string
  title: string
  agent: string
  kind: DeedKind
  text: string
  /** Who sent it (a role), for a message between agents. */
  from: string | null
  /** How a request was answered. */
  state: PermissionState | null
  /** Unix milliseconds. */
  ts: number
  /** So many of the same kind in a row, told as one. */
  count: number
}
export type DeedKind = 'started' | 'message' | 'received' | 'replied' | 'tool' | 'edit' | 'permission' | 'asked' | 'reported' | 'error' | 'done' | 'failed' | 'stopped'

export const DEEDS: Record<ActivityShow, readonly DeedKind[] | null> = {
  all: null,
  talk: ['message', 'received', 'replied', 'asked', 'permission'],
  work: ['tool', 'edit'],
  results: ['started', 'reported', 'error', 'done', 'failed', 'stopped']
}

export interface ActivityQuery {
  /** One workspace; null: all that are open. */
  root: string | null
  show: ActivityShow
}
/** The log from the newest on. Sent as what is new at its head, and how many of the lines before stay, counted from the end. */
export interface ActivityHead {
  head: Deed[]
  keep: number
}
