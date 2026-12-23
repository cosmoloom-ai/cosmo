import { newId, now } from './model'
import type { Store } from './store'
import { fields, listOf, num, oneOf, optStr, str } from './util/fields'
import * as lists from './util/lists'

/** Everything agents need from the user (questions, approvals) or tell them (reports, failures): `.cosmo/inbox.json`. */
export type InboxKind = 'question' | 'approval' | 'report' | 'error'
export type InboxState = 'open' | 'answered' | 'archived'

export interface InboxItem {
  id: string
  kind: InboxKind
  state: InboxState
  /** The agent, e.g. `Lead · Claude Code`. */
  from: string
  /** The run that waits for the answer, if any. */
  run_id: string | null
  /** The bus message this item answers (for `cosmo ask --wait`). */
  ref_id: string | null
  /** The agent's own permission request this approval stands for (its id in the run's chat): answering either settles both. */
  permission: string | null
  title: string
  body: string
  reply: string | null
  created: number
}

export const InboxItem = {
  new_: (kind: InboxKind, from: string, title: string, body: string): InboxItem => ({
    id: newId('i'), kind, state: 'open', from, run_id: null, ref_id: null, permission: null, title, body, reply: null, created: now()
  }),

  /** A kind from a newer Cosmo reads as a report: shown, with nothing to answer. */
  from(raw: unknown): InboxItem {
    const f = fields(raw)
    return {
      id: str(f.id, ''),
      kind: f.kind === undefined ? 'question' : oneOf(f.kind, ['question', 'approval', 'report', 'error'], 'report'),
      state: oneOf(f.state, ['open', 'answered', 'archived'], 'open'),
      from: str(f.from, ''),
      run_id: optStr(f.run_id),
      ref_id: optStr(f.ref_id),
      permission: optStr(f.permission),
      title: str(f.title, ''),
      body: str(f.body, ''),
      reply: optStr(f.reply),
      created: num(f.created, 0)
    }
  }
}

const FILE = 'inbox.json'
const read = listOf(InboxItem.from)

/** Answered and archived items go after this, and past this many the oldest do. */
const KEEP_SECS = 30 * 86_400
const KEEP_CLOSED = 500

/** All items, newest first. */
export const load = (store: Store): InboxItem[] => store.readJson(FILE, read).sort((a, b) => b.created - a.created)

export function push(store: Store, item: InboxItem): void {
  store.updateJson(FILE, read, (all) => {
    all.push(item)
    compact(all)
  })
}

/** Change one item; null when it is gone. */
export function update(store: Store, id: string, change: (item: InboxItem) => void): InboxItem | null {
  return store.updateJson(FILE, read, (all) => {
    const item = all.find((i) => i.id === id)
    if (item) change(item)
    return item ?? null
  })
}

/** Change every item `match` picks; how many that were. */
export function updateWhere(store: Store, match: (item: InboxItem) => boolean, change: (item: InboxItem) => void): number {
  return store.updateJson(FILE, read, (all) => {
    const matching = all.filter(match)
    matching.forEach(change)
    return matching.length
  })
}

/** Delete the items `match` picks; how many that were. An agent that waits for a deleted question goes on waiting in its terminal. */
export const removeWhere = (store: Store, match: (item: InboxItem) => boolean): number => store.updateJson(FILE, read, (all) => lists.removeWhere(all, match))

/** Open items always stay. */
function compact(all: InboxItem[]): void {
  const oldest = now() - KEEP_SECS
  const closed = all.filter((i) => i.state !== 'open').sort((a, b) => b.created - a.created)
  const kept = new Set(closed.filter((i) => i.created >= oldest).slice(0, KEEP_CLOSED))
  lists.removeWhere(all, (i) => i.state !== 'open' && !kept.has(i))
}
