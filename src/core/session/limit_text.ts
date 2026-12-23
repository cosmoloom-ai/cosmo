import { items, seconds, text } from './json'
import type { Json } from './json'

/** A usage limit an agent hit. */
export interface UsageLimit {
  /** `session` (5 h) or `weekly`, when the agent named it. */
  window: string | null
  /** Unix seconds when the limit resets, when known. */
  resets_at: number | null
}

const DAY = 86_400
const UNKNOWN_RESET_SECS = 600

/**
 * Whether a limit an agent reported at `seen` still holds at `now`, and is not one read back from an old record. One that
 * names no reset is taken to hold for `unknown` seconds.
 */
export function stillHolds(limit: UsageLimit, seen: number, now: number, unknown = UNKNOWN_RESET_SECS): boolean {
  return limit.resets_at === null ? seen >= now - unknown : limit.resets_at > now
}

/**
 * Claude's limit line, if `line` is one (never prose that mentions limits): `Claude AI usage limit reached|<epoch>` or
 * `You've hit your session limit · resets 3pm (America/New_York)`. `at`: when Claude wrote it (Unix seconds).
 */
export function claudeLimitLine(line: string, at: number): UsageLimit | null {
  const old = /^Claude AI usage limit reached\|\s*(\d+)$/.exec(line.trim())
  if (old) return { window: null, resets_at: Number(old[1]) }
  const hit = /^you['\u2019]ve hit your ((?:[\w-]+ ){0,3})limit\b/i.exec(line.trim())
  return hit && { window: /\b(?:session|weekly)\b/i.exec(hit[1]!)?.[0].toLowerCase() ?? null, resets_at: resetAt(line, at) }
}

/** The limit in a record of a Claude transcript: the reply of a turn the limit cut off. */
export function claudeLimit(v: Json, now: number): { limit: UsageLimit; at: number } | null {
  if (text(v.type) !== 'assistant' || v.isSidechain) return null
  const at = seconds(v.timestamp) ?? now
  for (const block of items(v.message?.content)) {
    const limit = claudeLimitLine(text(block?.text), at)
    if (limit) return { limit, at }
  }
  return null
}

const LIMIT_WORDS =
  /usage limit|hit your limit|resource[_ ]exhausted|exhausted your capacity|quota exceeded|exceeded your quota|quota will reset|quota reached/i

/**
 * A usage limit an agent reported as an error at `at` (never another error): "You've hit your usage limit … try again in
 * 2 hours 5 minutes", "… try again at 3:05 PM", "Your quota will reset after 2h5m3s".
 */
export function errorLimit(message: string, at: number): UsageLimit | null {
  if (!LIMIT_WORDS.test(message)) return null
  const window = /weekly/i.test(message) ? 'weekly' : /5[- ]hour|session limit/i.test(message) ? 'session' : null
  const after = resetAfter(message)
  return { window, resets_at: after === null ? resetAt(message, at) : at + after }
}

const UNIT_SECS: Record<string, number> = { d: DAY, h: 3600, m: 60, s: 1 }
const SPANS = /(?:try again in|resets? (?:after|in))((?:\s*(?:and\s+)?\d+\s*(?:d|h|m|s)[a-z]*,?)+)/i

/** The seconds in "try again in 2 days 3 hours", "reset after 2h5m3s", "resets in 41m". */
function resetAfter(message: string): number | null {
  let total = 0
  for (const [, count, unit] of (SPANS.exec(message)?.[1] ?? '').matchAll(/(\d+)\s*([dhms])/gi)) total += Number(count) * UNIT_SECS[unit!.toLowerCase()]!
  return total > 0 ? total : null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const RESETS = /\b(?:resets|try again at) (?:([a-z]{3}) (\d{1,2}), (?:(\d{4}), )?)?(\d{1,2})(?::(\d{2}))? ?(am|pm)\b(?: \(([^)]+)\))?/i

/** The time in "resets 3pm", "resets 3:30pm (Europe/Istanbul)", "resets Nov 20, 2027, 3pm": the first such time after `at`. */
function resetAt(message: string, at: number): number | null {
  const m = RESETS.exec(message)
  if (!m) return null
  const [, month, day, year, hour12, minute, half, zone] = m
  const hour = (Number(hour12) % 12) + (half!.toLowerCase() === 'pm' ? 12 : 0)
  try {
    const today = clockIn(zone, at)
    const when = (y: number, mon: number, d: number): number => timeIn(zone, Date.UTC(y, mon, d, hour, Number(minute ?? 0)))
    if (month === undefined) {
      const next = when(today.year, today.month, today.day)
      return next > at ? next : when(today.year, today.month, today.day + 1)
    }
    const mon = MONTHS.indexOf(month.toLowerCase())
    if (mon < 0) return null
    if (year !== undefined) return when(Number(year), mon, Number(day))
    // In December "Jan 2" is next year's.
    const thisYear = when(today.year, mon, Number(day))
    return thisYear > at - DAY ? thisYear : when(today.year + 1, mon, Number(day))
  } catch {
    // A zone this system does not know.
    return null
  }
}

/** The date a clock in `zone` (undefined: this machine's) shows at `at`, and how far ahead of UTC it is, in seconds. */
function clockIn(zone: string | undefined, at: number): { year: number; month: number; day: number; ahead: number } {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
  })
  const parts = new Map(format.formatToParts(at * 1000).map((p) => [p.type, Number(p.value)]))
  const [year, month, day] = [parts.get('year')!, parts.get('month')! - 1, parts.get('day')!]
  const shown = Date.UTC(year, month, day, parts.get('hour'), parts.get('minute'), parts.get('second'))
  return { year, month, day, ahead: shown / 1000 - at }
}

/** Unix seconds when a clock in `zone` shows what `wall` (ms) shows in UTC. */
function timeIn(zone: string | undefined, wall: number): number {
  const utc = wall / 1000
  const first = utc - clockIn(zone, utc).ahead
  // The clock may have changed (summer time) between the two.
  return utc - clockIn(zone, first).ahead
}
