import { locale } from '../i18n'
import { now } from '../model'
import { stillHolds } from './limit_text'
import type { UsageLimit } from './limit_text'
import type { Roots } from './session_files'
import { usageSince } from './usage_ledger'
import type { Account, Window } from './usage_ledger'

export type { UsageLimit, Window }

/** Sent when a usage limit has reset, to a chat that stopped on it. */
export const CONTINUE_MESSAGE = 'Continue where you left off. Retry with the same models you were using, including for subagents.'

const DAY = 86_400
/** A chat whose limit reset longer ago than this is not continued by itself: the user decides. */
export const MAX_OVERDUE_SECS = DAY

/** A provider's rate-limit windows as last seen. */
export interface RateLimits {
  /** `claude` or `codex`. */
  provider: string
  windows: Window[]
  /** Unix seconds of the record they came from. */
  seen_at: number
  /** The limit the agent stopped on, while it holds. */
  limit: UsageLimit | null
}

export const RateLimits = {
  /** The used share of the tightest window, in percent. */
  maxUsed: (r: RateLimits): number => Math.max(0, ...r.windows.map((w) => w.used_percent))
}

/** The latest windows and limits of every provider, from the transcripts of the last week; the tightest first. */
export async function collect(roots: Roots): Promise<RateLimits[]> {
  const at = now()
  const accounts = await usageSince(roots, at - 7 * DAY)
  return [codexWindows(accounts, at), claudeLimit(accounts, at)].filter((r) => r !== null).sort((a, b) => RateLimits.maxUsed(b) - RateLimits.maxUsed(a))
}

function codexWindows(accounts: readonly Account[], at: number): RateLimits | null {
  const [last] = accounts.flatMap((a) => a.windows ?? []).sort((a, b) => b.at - a.at)
  if (!last) return null
  // A window that has reset since then is a new one: nothing of it is used that we know of.
  const windows = last.windows.map((w) => (w.resets_at !== null && w.resets_at <= at ? { ...w, used_percent: 0, resets_at: null } : w))
  return { provider: 'codex', windows, seen_at: last.at, limit: null }
}

/** Claude writes no windows, only the line that a limit cut a turn off. */
function claudeLimit(accounts: readonly Account[], at: number): RateLimits | null {
  const holds = ({ limit, at: seen }: { limit: UsageLimit; at: number }): boolean => stillHolds(limit, seen, at, limit.window === 'weekly' ? 7 * DAY : 5 * 3600)
  const [last] = accounts.flatMap((a) => a.limit ?? []).filter(holds).sort((a, b) => b.at - a.at)
  return last ? { provider: 'claude', windows: [], seen_at: last.at, limit: last.limit } : null
}

/** A time (Unix seconds) as this machine's clock shows it: `15:30`, or `Dec 12 15:30` when it is not today. */
export function clock(at: number): string {
  const time = new Date(at * 1000)
  const hours = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(time)
  if (time.toDateString() === new Date().toDateString()) return hours
  return `${new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' }).format(time)} ${hours}`
}
