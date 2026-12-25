import type { DatabaseSync } from 'node:sqlite'
import { estimateTurn } from '../session/prices'
import type { Counted, DayRow, ModelRow, Stats, Tokens, UsedRow } from '../session/stats'
import type { TurnUsage } from '../session/types'
import { change } from '../util/sqlite'

/**
 * What the agents used in a project, by conversation, day and model. It outlives the chats, and the agents' own records: Claude Code
 * deletes them after a month. `turn`: empty for what comes from such a record, which is counted as a whole each time; else the turn that
 * an agent told of. `cost`: USD; null when the price is not known.
 */
export const TABLE = `
  CREATE TABLE usage (
    agent TEXT NOT NULL, conversation TEXT NOT NULL, turn TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL,
    input INTEGER NOT NULL, output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost REAL,
    PRIMARY KEY (agent, conversation, turn, day, model)
  ) WITHOUT ROWID;
`
const KINDS = ['input', 'output', 'cache_read', 'cache_write'] as const satisfies (keyof Tokens)[]

/** The record of a conversation says this now: it takes the place of what it said before. Most say the same as last time, and nothing is written. */
export function putConversation(db: DatabaseSync, agent: Counted, conversation: string, rows: readonly UsedRow[]): void {
  const columns = `day, model, ${KINDS.join(', ')}, cost`
  const before = db.prepare(`SELECT ${columns} FROM usage WHERE agent = ? AND conversation = ? AND turn = '' ORDER BY day, model`).all(agent, conversation)
  const next = rows.map(({ day, model, tokens, cost }) => [day, model, ...KINDS.map((kind) => tokens[kind]), cost]).sort()
  if (JSON.stringify(before.map((row) => Object.values(row))) !== JSON.stringify(next)) put(db, agent, conversation, '', rows)
}

export function putTurn(db: DatabaseSync, agent: Counted, conversation: string, day: string, { turn, model, tokens, cost }: TurnUsage): void {
  const paid = cost?.of === 'conversation' ? Math.max(0, cost.usd - othersCost(db, agent, conversation, turn)) : cost?.usd
  put(db, agent, conversation, turn, [{ day, model, tokens, cost: paid ?? estimateTurn(model, tokens) }])
}

/** What the other turns of a conversation cost. */
function othersCost(db: DatabaseSync, agent: Counted, conversation: string, turn: string): number {
  const row = db.prepare('SELECT total(cost) AS cost FROM usage WHERE agent = ? AND conversation = ? AND turn <> ?').get(agent, conversation, turn)
  return (row as { cost: number }).cost
}

function put(db: DatabaseSync, agent: Counted, conversation: string, turn: string, rows: readonly UsedRow[]): void {
  change(db.prepare('DELETE FROM usage WHERE agent = ? AND conversation = ? AND turn = ?'), agent, conversation, turn)
  const add = db.prepare(`INSERT INTO usage (agent, conversation, turn, day, model, ${KINDS.join(', ')}, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const { day, model, tokens, cost } of rows) change(add, agent, conversation, turn, day, model, ...KINDS.map((kind) => tokens[kind]), cost)
}

/** All that was used from the date `from` on. */
export function sums(db: DatabaseSync, from: string): Stats {
  const all = KINDS.map((kind) => `sum(${kind}) AS ${kind}`).join(', ')
  const days = db.prepare(`SELECT day, agent, ${all} FROM usage WHERE day >= ? GROUP BY day, agent ORDER BY day, agent`).all(from) as unknown as (Tokens & Omit<DayRow, 'tokens'>)[]
  // One price that is not known leaves the sum unknown.
  const cost = 'CASE WHEN count(cost) = count(*) THEN sum(cost) END AS cost'
  const models = db.prepare(`SELECT agent, model, ${all}, ${cost} FROM usage WHERE day >= ? GROUP BY agent, model ORDER BY sum(${KINDS.join(' + ')}) DESC`).all(from) as unknown as (Tokens & Omit<ModelRow, 'tokens'>)[]
  return {
    days: days.map(({ day, agent, ...tokens }) => ({ day, agent, tokens })),
    models: models.map(({ agent, model, cost, ...tokens }) => ({ agent, model, tokens, cost }))
  }
}
