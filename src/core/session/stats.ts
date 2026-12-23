import { now } from '../model'
import type { HistoryAgent, Roots } from './session_files'
import { usageSince } from './usage_ledger'
import type { Tokens as Counts } from './usage_ledger'

export type Tokens = Counts

export const Tokens = {
  total: (t: Tokens): number => t.input + t.output + t.cache_read + t.cache_write
}

/** What one agent used of one model. */
export interface ModelRow {
  agent: HistoryAgent
  model: string
  tokens: Tokens
  /** Estimated USD; null: the model's price is not known. */
  cost: number | null
}

/** What one agent used on one day. */
export interface DayRow {
  /** The local date, `YYYY-MM-DD`. */
  day: string
  agent: HistoryAgent
  tokens: Tokens
}

export interface Stats {
  /** Oldest first. */
  days: DayRow[]
  /** Most tokens first. */
  models: ModelRow[]
}

export const Stats = {
  /** The estimated cost of all models with a known price, and whether some have none. */
  totalCost: ({ models }: Stats): [usd: number, partial: boolean] => [models.reduce((sum, m) => sum + (m.cost ?? 0), 0), models.some((m) => m.cost === null)],

  totalTokens: ({ models }: Stats): number => models.reduce((sum, m) => sum + Tokens.total(m.tokens), 0)
}

/** What the agents used in the last `days` days, by day and by model, from their own records. */
export async function collect(roots: Roots, days: number): Promise<Stats> {
  const since = now() - days * 86_400
  const byDay = new Map<string, DayRow>()
  const byModel = new Map<string, ModelRow>()
  // The transcript of a resumed or forked session repeats the requests of the old one.
  const counted = new Set<string>()
  for (const { agent, requests } of await usageSince(roots, since)) {
    for (const [id, { at, model, tokens, cost }] of requests) {
      if (at < since || counted.has(id)) continue
      if (!id.startsWith('#')) counted.add(id)
      const day = dayOf(at)
      add(byDay, `${day} ${agent}`, () => ({ day, agent, tokens: none() }), tokens)
      const row = add(byModel, `${agent} ${model}`, () => ({ agent, model, tokens: none(), cost: 0 }), tokens)
      row.cost = row.cost === null || cost === null ? null : row.cost + cost
    }
  }
  return {
    days: [...byDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row),
    models: [...byModel.values()].sort((a, b) => Tokens.total(b.tokens) - Tokens.total(a.tokens))
  }
}

const none = (): Tokens => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 })

function add<T extends { tokens: Tokens }>(rows: Map<string, T>, key: string, empty: () => T, tokens: Tokens): T {
  let row = rows.get(key)
  if (!row) rows.set(key, (row = empty()))
  for (const kind of ['input', 'output', 'cache_read', 'cache_write'] as const) row.tokens[kind] += tokens[kind]
  return row
}

/** Clocks change by quarters of an hour at the finest, so all requests in one have the same date. */
const QUARTER = 900
const dates = new Map<number, string>()

function dayOf(at: number): string {
  const quarter = Math.floor(at / QUARTER)
  let day = dates.get(quarter)
  if (day === undefined) {
    const d = new Date(at * 1000)
    day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
    dates.set(quarter, day)
  }
  return day
}
