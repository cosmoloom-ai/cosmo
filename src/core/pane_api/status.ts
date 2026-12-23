import type { RunState } from '../orchestrator'
import { invalid } from './errors'

/** Agent statuses, least urgent first. */
export const STATUSES = ['unknown', 'idle', 'working', 'done', 'blocked'] as const

export type Status = (typeof STATUSES)[number]

const isStatus = (s: unknown): s is Status => STATUSES.includes(s as Status)

/** An agent name: a lowercase letter, then up to 31 lowercase letters, digits, `_` or `-`. */
export const validAgentName = (name: string): boolean => /^[a-z][a-z0-9_-]{0,31}$/.test(name)

/** The statuses a wait ends on; none given: idle, done or blocked. */
export function untilStates(raw: unknown): Status[] {
  if (raw !== undefined && raw !== null && typeof raw !== 'string' && !Array.isArray(raw)) throw invalid('`until` is a list of statuses')
  const given = [raw ?? []].flat()
  const odd = given.find((s) => !isStatus(s))
  if (odd !== undefined) throw invalid(`unknown status \`${odd}\`: idle, working, blocked, done or unknown`)
  return given.length ? (given as Status[]) : ['idle', 'done', 'blocked']
}

const RUN_STATUS: Record<RunState, Status> = {
  queued: 'unknown',
  working: 'working',
  waiting_on_agent: 'working',
  waiting: 'blocked',
  idle: 'idle',
  done: 'idle',
  failed: 'idle',
  stopped: 'idle'
}

/**
 * A session's status: `blocked` waits for the user, `done` finished a turn nobody looked at yet, `idle` waits for a
 * prompt (a finished session too: a prompt resumes it), `unknown` before it starts.
 */
export function status(state: RunState, unseen: boolean): Status {
  const s = RUN_STATUS[state]
  return s === 'idle' && unseen ? 'done' : s
}

/** The most urgent of some statuses (`unknown` for none). */
export function rollup(statuses: Iterable<Status>): Status {
  let top = 0
  for (const s of statuses) top = Math.max(top, STATUSES.indexOf(s))
  return STATUSES[top]!
}

/** The events `events.subscribe` streams. */
export const EVENTS = [
  'workspace.opened',
  'workspace.closed',
  'workspace.activated',
  'workspace.renamed',
  'tab.opened',
  'tab.closed',
  'tab.activated',
  'tab.renamed',
  'terminal.opened',
  'terminal.closed',
  'terminal.exited',
  'terminal.activated',
  'agent.appeared',
  'agent.left',
  'agent.status',
  'layout.changed'
] as const

/** One wish of an `events.subscribe` request: an event, perhaps only of one terminal or with one status. */
export interface Subscription {
  event: (typeof EVENTS)[number]
  terminal?: string
  status?: Status
}

/** The subscriptions of a request. */
export function checkSubscriptions(params: { subscriptions?: unknown }): Subscription[] {
  const wanted = params.subscriptions
  if (!Array.isArray(wanted) || !wanted.length) throw invalid('`subscriptions` is required')
  for (const s of wanted as Partial<Record<string, unknown>>[]) {
    if (!EVENTS.includes(s?.event as never)) throw invalid(`unknown event \`${s?.event ?? ''}\``)
    if (typeof s.status === 'string' && !isStatus(s.status)) throw invalid(`unknown status \`${s.status}\``)
  }
  return wanted as Subscription[]
}
