import { isZone, Zone } from './zone'

/**
 * When an automation runs. A schedule is an RRULE (`FREQ=HOURLY|DAILY|WEEKLY` with `BYDAY` (weekly), `BYHOUR` (daily,
 * weekly) and `BYMINUTE`; other parts are refused) or a five-field cron expression. Its hours and days are read on the
 * automation's time zone.
 */
export interface Schedule {
  minutes: number[]
  hours: number[]
  /** Days of the month (1-31) and months (1-12). */
  days: Set<number>
  months: Set<number>
  /** 0 = Sunday. */
  weekdays: Set<number>
  /** Cron with both day fields given: a date matches when either does. */
  either: boolean
  /**
   * Hourly rules and cron with `*` in the minute or hour follow the clock through a daylight saving change: a repeated
   * hour runs twice, a skipped one not at all. Fixed times run once each day, a skipped one as much later as was skipped.
   */
  rolling: boolean
}

/** The presets of the schedule picker. */
export type Preset = 'hourly' | 'daily' | 'weekdays' | 'weekly'

const PRESETS: readonly Preset[] = ['hourly', 'daily', 'weekdays', 'weekly']

export const Preset = {
  all: (): readonly Preset[] => PRESETS,
  parse: (s: string): Preset | null => PRESETS.find((p) => p === s.trim().toLowerCase()) ?? null
}

/** A schedule without a language, to be put in words. `custom`: no preset names it, shown as written. */
export type Describe =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily' | 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; hour: number; minute: number; day: number }
  | { kind: 'custom'; value: string }
  | { kind: 'invalid' }

/** A time that never comes: what `next_run_at` is for a schedule that cannot be read. */
export const NEVER = Number.MAX_SAFE_INTEGER

const DAY = 86_400
/** February 29 can be 8 years away (across 2100). */
const SCAN_DAYS = 9 * 366
const MAX_LENGTH = 2048
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

const range = (from: number, to: number, step = 1): number[] => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step)
const EVERY = { minutes: range(0, 59), hours: range(0, 23), days: range(1, 31), months: range(1, 12), weekdays: range(0, 6) }

/** The RRULE a preset stores. */
export function buildRrule(preset: Preset, hour: number, minute: number, day: number): string {
  if (preset === 'hourly') return `FREQ=HOURLY;BYMINUTE=${minute}`
  const at = `BYHOUR=${hour};BYMINUTE=${minute}`
  if (preset === 'daily') return `FREQ=DAILY;${at}`
  return `FREQ=WEEKLY;BYDAY=${preset === 'weekdays' ? 'MO,TU,WE,TH,FR' : DAY_CODES[day]};${at}`
}

/** Read a schedule; throws, saying what is wrong, also for one that never runs. */
export function parse(text: string): Schedule {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('the schedule is empty')
  if (trimmed.length > MAX_LENGTH) throw new Error('the schedule is too long')
  if (trimmed.includes('=')) return parseRrule(trimmed)
  const cron = parseCron(trimmed)
  const first = dayOf(Date.UTC(2024, 0, 1) / 1000)
  if (!range(first, first + SCAN_DAYS).some((day) => onDay(cron, day))) throw new Error(`"${trimmed}" never runs`)
  return cron
}

function parseRrule(text: string): Schedule {
  const parts = new Map<string, string>()
  for (const part of text.split(';').map((p) => p.trim())) {
    if (!part) continue
    const [, key, value] = /^([^=]*)=(.*)$/.exec(part)?.map((s) => s.trim().toUpperCase()) ?? []
    if (key === undefined || value === undefined) throw new Error(`"${part}" is not KEY=VALUE`)
    if (parts.has(key)) throw new Error(`${key} is given twice`)
    parts.set(key, value)
  }
  for (const [key, value] of parts) {
    if (!/^(FREQ|BYHOUR|BYMINUTE|BYDAY)$/.test(key) && !harmless(key, value)) throw new Error(`${key}=${value} is not supported`)
  }
  const number = (key: string, what: string, max: number): number | null => {
    const value = parts.get(key)
    if (value === undefined) return null
    if (!/^\d+$/.test(value) || Number(value) > max) throw new Error(`${key}=${value} is not ${what} 0-${max}`)
    return Number(value)
  }
  const hour = number('BYHOUR', 'an hour', 23)
  const minute = number('BYMINUTE', 'a minute', 59) ?? 0
  const weekdays = parts.has('BYDAY') ? parts.get('BYDAY')!.split(',').map((d) => d.trim()).filter(Boolean).map(dayCode) : null
  const every = { minutes: [minute], hours: [hour ?? 9], days: new Set(EVERY.days), months: new Set(EVERY.months), weekdays: new Set(EVERY.weekdays), either: false, rolling: false }
  switch (parts.get('FREQ')) {
    case 'HOURLY':
      if (hour !== null || weekdays) throw new Error('FREQ=HOURLY takes only BYMINUTE')
      return { ...every, hours: EVERY.hours, rolling: true }
    case 'DAILY':
      if (weekdays) throw new Error('FREQ=DAILY takes BYHOUR and BYMINUTE')
      return every
    case 'WEEKLY':
      if (!weekdays?.length) throw new Error('FREQ=WEEKLY needs BYDAY')
      return { ...every, weekdays: new Set(weekdays) }
    case undefined:
      throw new Error('the RRULE needs FREQ=HOURLY, DAILY or WEEKLY')
    default:
      throw new Error(`FREQ=${parts.get('FREQ')} is not supported (HOURLY, DAILY or WEEKLY)`)
  }
}

/** Parts that say what happens anyway. */
const harmless = (key: string, value: string): boolean =>
  (key === 'INTERVAL' && value === '1') || (key === 'BYSECOND' && value === '0') || (key === 'WKST' && DAY_CODES.includes(value))

function dayCode(code: string): number {
  const day = DAY_CODES.indexOf(code)
  if (day < 0) throw new Error(`BYDAY has an unknown day "${code}"`)
  return day
}

function parseCron(text: string): Schedule {
  const fields = text.split(/\s+/).map((f) => (f === '?' ? '*' : f))
  if (fields.length !== 5) throw new Error('a cron schedule has five fields: minute hour day-of-month month day-of-week')
  const [minute, hour, day, month, weekday] = fields as [string, string, string, string, string]
  const given = (f: string): boolean => f !== '*' && !f.startsWith('*/')
  return {
    minutes: cronField(minute, 'minute', 0, 59),
    hours: cronField(hour, 'hour', 0, 23),
    days: new Set(cronField(day, 'day of month', 1, 31)),
    months: new Set(cronField(month, 'month', 1, 12, MONTHS)),
    // 7 is Sunday too.
    weekdays: new Set(cronField(weekday, 'day of week', 0, 7, DAY_NAMES.map((d) => d.slice(0, 3).toUpperCase())).map((d) => d % 7)),
    either: given(day) && given(weekday),
    rolling: minute.includes('*') || hour.includes('*')
  }
}

/** The values of a cron field, ascending: lists of `a`, `a-b` and a star, each also with a step (`a-b/n`); `names` count from `min`. */
function cronField(field: string, what: string, min: number, max: number, names: string[] = []): number[] {
  const value = (word: string): number => {
    const name = names.indexOf(word.toUpperCase())
    if (name >= 0) return name + min
    if (!/^\d+$/.test(word)) throw new Error(`"${word}" is not a ${what}`)
    const n = Number(word)
    if (n < min || n > max) throw new Error(`${what} ${n} is not from ${min} to ${max}`)
    return n
  }
  const found = new Set<number>()
  for (const term of field.split(',')) {
    if (!term) throw new Error(`the ${what} field has an empty term`)
    const [span, every, more] = term.split('/') as [string, string?, string?]
    const step = every === undefined ? 1 : Number(every)
    if (more !== undefined || (every !== undefined && !/^\d+$/.test(every))) throw new Error(`"${term.slice(span.length + 1)}" is not a step`)
    if (step < 1 || step > max - min + 1) throw new Error(`step ${step} does not fit the ${what} field`)
    const [, start, end] = /^([^-]*)(?:-(.*))?$/.exec(span)!
    const from = span === '*' ? min : value(start!)
    // `a/n` runs from a to the end of the field; a week may end on Sunday (`SAT-SUN`).
    let last = end !== undefined ? value(end) : span === '*' || every !== undefined ? max : from
    if (last === 0 && max === 7) last = 7
    if (from > last) throw new Error(`${what} range ${from}-${last} runs backwards`)
    for (const n of range(from, last, step)) found.add(n)
  }
  return [...found].sort((a, b) => a - b)
}

/** The number of the day (from 1970) a wall-clock time falls on. */
const dayOf = (wall: number): number => Math.floor(wall / DAY)

function onDay(s: Schedule, day: number): boolean {
  const date = new Date(day * DAY * 1000)
  if (!s.months.has(date.getUTCMonth() + 1)) return false
  const [byDate, byWeekday] = [s.days.has(date.getUTCDate()), s.weekdays.has(date.getUTCDay())]
  return s.either ? byDate || byWeekday : byDate && byWeekday
}

/** Every time on a day of the zone's clock, ascending. */
function timesOn(s: Schedule, day: number, zone: Zone): number[] {
  if (!onDay(s, day)) return []
  const start = day * DAY
  const walls = s.hours.flatMap((h) => s.minutes.map((m) => start + h * 3600 + m * 60))
  if (!s.rolling) return [...new Set(walls.map((w) => zone.at(w)))].sort((a, b) => a - b)
  return zone.stretches(start).flatMap(({ from, to }) => {
    const offset = zone.wall(from) - from
    return walls.map((w) => w - offset).filter((t) => t >= from && t < to)
  })
}

/** The first time after `after` (and not before `from`) the schedule names; null for none within years. */
export function nextAfter(s: Schedule, from: number, after: number, zone: Zone): number | null {
  const anchor = Math.max(after, from - 1)
  const first = dayOf(zone.wall(anchor))
  for (let day = first; day < first + SCAN_DAYS; day++) {
    const time = timesOn(s, day, zone).find((t) => t > anchor)
    if (time !== undefined) return time
  }
  return null
}

/** The latest time at or before `now` (and not before `from`) the schedule names. */
export function latestAtOrBefore(s: Schedule, from: number, now: number, zone: Zone): number | null {
  if (now < from) return null
  const last = dayOf(zone.wall(now))
  const first = Math.max(dayOf(zone.wall(from)) - 1, last - SCAN_DAYS)
  for (let day = last; day >= first; day--) {
    const time = timesOn(s, day, zone).findLast((t) => t <= now)
    if (time !== undefined) return time >= from ? time : null
  }
  return null
}

/** Check a time zone name (empty: this computer's). */
export function checkZone(name: string): void {
  if (!isZone(name)) throw new Error(`"${name.trim()}" is not a time zone (use an IANA name such as Europe/Istanbul)`)
}

/** What a saved schedule says. */
export function describe(text: string): Describe {
  let s: Schedule
  try {
    s = parse(text)
  } catch {
    return { kind: 'invalid' }
  }
  const [everyDate, everyWeekday] = [s.days.size === 31, s.weekdays.size === 7]
  const daily = s.months.size === 12 && (s.either ? everyDate || everyWeekday : everyDate && everyWeekday)
  const weekly = s.months.size === 12 && !s.either && everyDate
  const [hour, minute] = [s.hours[0]!, s.minutes[0]!]
  if (s.minutes.length === 1) {
    if (s.hours.length === 24 && daily) return { kind: 'hourly', minute }
    if (s.hours.length === 1 && daily) return { kind: 'daily', hour, minute }
    if (s.hours.length === 1 && weekly && [...s.weekdays].sort().join() === '1,2,3,4,5') return { kind: 'weekdays', hour, minute }
    if (s.hours.length === 1 && weekly && s.weekdays.size === 1) return { kind: 'weekly', hour, minute, day: [...s.weekdays][0]! }
  }
  return { kind: 'custom', value: text.trim() }
}

const two = (n: number): string => String(n).padStart(2, '0')

/** In English words, for the `cosmo` command. */
export function labelEn(text: string): string {
  const d = describe(text)
  switch (d.kind) {
    case 'hourly':
      return `Hourly at :${two(d.minute)}`
    case 'daily':
    case 'weekdays':
      return `${d.kind === 'daily' ? 'Daily' : 'Weekdays'} at ${two(d.hour)}:${two(d.minute)}`
    case 'weekly':
      return `${DAY_NAMES[d.day]}s at ${two(d.hour)}:${two(d.minute)}`
    case 'custom':
      return d.value
    case 'invalid':
      return 'Invalid schedule'
  }
}

/** A time on this computer's clock, `2026-12-10 09:00` (`-` for none). */
export function localTime(t: number): string {
  if (t <= 0 || t >= NEVER) return '-'
  return new Date(Zone.of('').wall(t) * 1000).toISOString().slice(0, 16).replace('T', ' ')
}

/** `HH:MM` as hour and minute. */
export function parseTime(s: string): [hour: number, minute: number] | null {
  const [, hour, minute] = /^\s*(\d{1,2}):(\d{1,2})\s*$/.exec(s)?.map(Number) ?? []
  return hour !== undefined && minute !== undefined && hour <= 23 && minute <= 59 ? [hour, minute] : null
}

/** A day of the week, 0 = Sunday: a number (7 is Sunday too) or a name or its beginning (`mon`, `TH`). */
export function parseDay(s: string): number | null {
  const word = s.trim().toLowerCase()
  if (/^[0-7]$/.test(word)) return Number(word) % 7
  const day = word.length < 2 ? -1 : DAY_NAMES.findIndex((name) => name.toLowerCase().startsWith(word))
  return day < 0 ? null : day
}
