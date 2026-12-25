import { now } from '../model'
import type { AgentKind } from '../providers'
import type { HistoryAgent, Roots, SessionFile } from './session_files'
import { usageOfEach, usageSince } from './usage_ledger'
import type { Account, Request, Tokens as Counts } from './usage_ledger'

export type Tokens = Counts

export const Tokens = {
  total: (t: Tokens): number => t.input + t.output + t.cache_read + t.cache_write
}

/** Who used it: those with records by their name in these, the others by their kind. */
export type Counted = HistoryAgent | AgentKind

export const kindOf = (agent: Counted): AgentKind => (agent === 'claude' ? 'claude_code' : agent)

/** What one agent used of one model. */
export interface ModelRow {
  agent: Counted
  model: string
  tokens: Tokens
  /** Estimated USD; null: the model's price is not known. */
  cost: number | null
}

/** What one agent used on one day. */
export interface DayRow {
  /** The local date, `YYYY-MM-DD`. */
  day: string
  agent: Counted
  tokens: Tokens
}

/** What a conversation used of one model on one day. */
export interface UsedRow extends Omit<ModelRow, 'agent'> {
  day: string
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
  const counted = new Set<string>()
  for (const account of await usageSince(roots, since)) {
    const { agent } = account
    for (const { at, model, tokens, cost } of notCounted(account, counted, since)) {
      const day = dayOf(at)
      add(byDay, `${day} ${agent}`, () => ({ day, agent, tokens: none() }), tokens)
      addCost(add(byModel, `${agent} ${model}`, () => ({ agent, model, tokens: none(), cost: 0 }), tokens), cost)
    }
  }
  return {
    days: [...byDay].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row),
    models: [...byModel.values()].sort((a, b) => Tokens.total(b.tokens) - Tokens.total(a.tokens))
  }
}

/** What each of these conversations used, by day and model. What several of them repeat counts for the first. */
export async function usedIn(files: readonly SessionFile[]): Promise<UsedRow[][]> {
  const counted = new Set<string>()
  return (await usageOfEach(files)).map((accounts) => {
    const rows = new Map<string, UsedRow>()
    for (const account of accounts) {
      for (const { at, model, tokens, cost } of notCounted(account, counted)) {
        const day = dayOf(at)
        addCost(add(rows, `${day} ${model}`, () => ({ day, model, tokens: none(), cost: 0 }), tokens), cost)
      }
    }
    return [...rows.values()]
  })
}

/** The transcript of a resumed or forked session repeats the requests of the old one: each counts once. */
function* notCounted({ requests }: Account, counted: Set<string>, since = 0): Generator<Request> {
  for (const [id, request] of requests) {
    if (request.at < since || counted.has(id)) continue
    if (!id.startsWith('#')) counted.add(id)
    yield request
  }
}

const none = (): Tokens => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 })

function add<T extends { tokens: Tokens }>(rows: Map<string, T>, key: string, empty: () => T, tokens: Tokens): T {
  let row = rows.get(key)
  if (!row) rows.set(key, (row = empty()))
  for (const kind of ['input', 'output', 'cache_read', 'cache_write'] as const) row.tokens[kind] += tokens[kind]
  return row
}

/** One price that is not known leaves the sum unknown. */
function addCost(row: { cost: number | null }, cost: number | null): void {
  row.cost = row.cost === null || cost === null ? null : row.cost + cost
}

/** Clocks change by quarters of an hour at the finest, so all requests in one have the same date. */
const QUARTER = 900
const dates = new Map<number, string>()

/** The local date of a time in Unix seconds, `YYYY-MM-DD`. */
export function dayOf(at: number): string {
  const quarter = Math.floor(at / QUARTER)
  let day = dates.get(quarter)
  if (day === undefined) {
    const d = new Date(at * 1000)
    day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
    dates.set(quarter, day)
  }
  return day
}
