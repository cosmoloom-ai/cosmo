import { limiter } from '../util/async'
import { usageOf } from './claude'
import { number, parse, seconds, text } from './json'
import type { Json } from './json'
import { claudeLimit } from './limit_text'
import type { UsageLimit } from './limit_text'
import { estimateCost } from './prices'
import { scanLines } from './scan_lines'
import type { Marks } from './scan_lines'
import { sessionFiles, subagentFiles, written } from './session_files'
import type { HistoryAgent, Roots, SessionFile } from './session_files'

export interface Tokens {
  input: number
  output: number
  cache_read: number
  cache_write: number
}

/** One request an agent made to its model. */
export interface Request {
  /** Unix seconds. */
  at: number
  model: string
  tokens: Tokens
  /** Estimated USD; null: the model's price is not known. */
  cost: number | null
}

/** One rate-limit window of a provider. */
export interface Window {
  /** `5h`, `weekly`, or the window's length. */
  label: string
  used_percent: number
  /** Unix seconds. */
  resets_at: number | null
}

/** What was read of one transcript, and how far. Transcripts only grow, so only their new part is read. */
export class Account {
  /** By the ids of reply and request: a reply is written as several records, each with the counts so far. */
  readonly requests = new Map<string, Request>()
  limit: { at: number; limit: UsageLimit } | null = null
  windows: { at: number; windows: Window[] } | null = null
  private offset = 0
  private model = 'unknown'
  private total = -1

  constructor(readonly agent: HistoryAgent, private readonly inode: number) {}

  /** Whether `file` is the one read so far; not when it was cut or replaced. */
  isOf(file: SessionFile): boolean {
    return file.inode === this.inode && file.size >= this.offset
  }

  async read(file: SessionFile): Promise<void> {
    if (file.size === this.offset) return
    const take = (line: string): void => {
      const v = parse(line)
      if (v) this[this.agent](v, seconds(v.timestamp) ?? Math.floor(file.modified / 1000))
    }
    this.offset = await scanLines(file.path, this.offset, MARKS[this.agent], take)
  }

  private claude(v: Json, at: number): void {
    const hit = claudeLimit(v, at)
    if (hit) this.limit = hit
    const usage = usageOf(v)
    if (!usage) return
    const id = `${text(v.message?.id)}:${text(v.requestId)}`
    const { model, input, output, cache_read, cache_write } = usage
    const tokens = { input, output, cache_read, cache_write }
    const cost = estimateCost('claude', model, tokens, number(v.message?.usage?.cache_creation?.ephemeral_1h_input_tokens))
    this.requests.set(id === ':' ? `#${this.requests.size}` : id, { at, model, tokens, cost })
  }

  private codex(v: Json, at: number): void {
    const p = v.payload
    if (text(v.type) === 'turn_context') this.model = text(p?.model) || this.model
    if (text(p?.type) !== 'token_count') return
    const windows = rateWindows(p?.rate_limits, at)
    if (windows.length > 0) this.windows = { at, windows }
    const last = p?.info?.last_token_usage
    // The same event again (for its rate limits, say) stands for no new request.
    const total = number(p?.info?.total_token_usage?.total_tokens)
    if (!last || (total > 0 && total === this.total)) return
    this.total = total
    const cached = number(last.cached_input_tokens)
    const tokens = { input: Math.max(0, number(last.input_tokens) - cached), output: number(last.output_tokens), cache_read: cached, cache_write: 0 }
    this.requests.set(`#${this.requests.size}`, { at, model: this.model, tokens, cost: estimateCost('codex', this.model, tokens) })
  }
}

const MARKS: Record<HistoryAgent, Marks> = {
  claude: { any: ['"usage"', 've hit your ', 'usage limit reached|'] },
  codex: { any: ['"turn_context"', '"token_count"'] }
}

/** The windows of a `token_count` event's `rate_limits`, seen at `at`. */
export function rateWindows(limits: Json | undefined, at: number): Window[] {
  return (['primary', 'secondary'] as const).flatMap((key) => {
    const w = limits?.[key]
    if (typeof w?.used_percent !== 'number') return []
    const left = number(w.resets_in_seconds)
    const resets_at = number(w.resets_at) || (left > 0 ? at + left : null)
    return [{ label: windowLabel(number(w.window_minutes) || (key === 'primary' ? 300 : 10_080)), used_percent: w.used_percent, resets_at }]
  })
}

function windowLabel(minutes: number): string {
  if (minutes === 10_080) return 'weekly'
  return minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`
}

/** The last used at the end. */
const accounts = new Map<string, Account>()
/** Of the files that were not asked for this time, as many are kept (a shorter period looks at fewer of them). */
const SPARE = 2000
/** Limits and stats are asked for together: the second finds all read. */
const oneAtATime = limiter(1)

/** What the transcripts written since `since` (Unix seconds) say about usage, the last written first. */
export function usageSince(roots: Roots, since: number): Promise<Account[]> {
  return oneAtATime(async () => {
    const found: Account[] = []
    for (const file of await sessionFiles(roots, since)) found.push(...(await withSubagents(file, since)))
    for (const path of accounts.keys()) {
      if (accounts.size <= found.length + SPARE) break
      accounts.delete(path)
    }
    return found
  })
}

/** What each of these conversations says about usage, its subagents included. */
export function usageOfEach(files: readonly SessionFile[]): Promise<Account[][]> {
  return oneAtATime(async () => {
    const found: Account[][] = []
    for (const file of files) found.push(await withSubagents(file, 0))
    return found
  })
}

/** What a conversation used, and what that costs at the vendors' prices; `cost`: null when a model's price is not known. */
export interface Spent {
  tokens: Tokens
  cost: number | null
}

/** What one conversation used so far, its subagents included. */
export function usageIn(transcript: string, agent: HistoryAgent): Promise<Spent> {
  return oneAtATime(async () => {
    const total: Tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
    let cost: number | null = 0
    for (const file of await written([transcript], agent, 0)) {
      for (const { requests } of await withSubagents(file, 0)) {
        for (const { tokens, cost: price } of requests.values()) {
          for (const kind of Object.keys(total) as (keyof Tokens)[]) total[kind] += tokens[kind]
          cost = cost === null || price === null ? null : cost + price
        }
      }
    }
    return { tokens: total, cost }
  })
}

async function withSubagents(file: SessionFile, since: number): Promise<Account[]> {
  const found = [await accountOf(file)]
  for (const own of file.agent === 'claude' ? await subagentFiles(file, since) : []) found.push(await accountOf(own))
  return found
}

async function accountOf(file: SessionFile): Promise<Account> {
  const known = accounts.get(file.path)
  const account = known?.isOf(file) ? known : new Account(file.agent, file.inode)
  accounts.delete(file.path)
  accounts.set(file.path, account)
  // One that cannot be read now counts as far as it was read.
  await account.read(file).catch(() => {})
  return account
}
