/** Numbers and dates along an axis. */

const DAY = 86_400_000

export interface Moment {
  /** Days, or the number itself. */
  at: number
  isDate: boolean
  /** What it stands for lasts this long: a day, a month, a year. */
  span: number
}

/** A date (`2027`, `2027-01`, `2027-01-15`), a quarter (`2027-Q2`) or a number. A whole number with four digits is a year. */
export function moment(text: string | null | undefined): Moment | null {
  const words = text?.trim() ?? ''
  const date = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:T.*)?$/.exec(words)
  if (date) {
    const [year, month, day] = [Number(date[1]), date[2] && Number(date[2]), date[3] && Number(date[3])]
    const at = Date.UTC(year, (month || 1) - 1, day || 1) / DAY
    const next = day ? at + 1 : Date.UTC(month ? year : year + 1, month || 0, 1) / DAY
    return { at, isDate: true, span: next - at }
  }
  const quarter = /^(?<year>\d{4})[-\s]?Q(?<nth>[1-4])$/i.exec(words) ?? /^Q(?<nth>[1-4])[-\s]?(?<year>\d{4})$/i.exec(words)
  if (quarter) {
    const [year, first] = [Number(quarter.groups!.year), (Number(quarter.groups!.nth) - 1) * 3]
    const at = Date.UTC(year, first, 1) / DAY
    return { at, isDate: true, span: Date.UTC(year, first + 3, 1) / DAY - at }
  }
  const number = /^[^\d-]*(-?\d+(?:\.\d+)?)\D*$/.exec(words)
  return number ? { at: Number(number[1]), isDate: false, span: 0 } : null
}

export interface Tick {
  at: number
  text: string
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** Ticks of dates at most `most` in number: days, weeks, months, quarters or years. */
export function dateTicks(from: number, to: number, most: number): Tick[] {
  const days = to - from
  if (days <= most) return Array.from({ length: Math.ceil(days) }, (_, i) => day(Math.ceil(from) + i))
  if (days / 7 <= most) {
    // Weeks begin on Monday: day 4 of the count is one.
    const first = Math.ceil((from - 4) / 7) * 7 + 4
    return Array.from({ length: Math.floor((to - first - 0.001) / 7) + 1 }, (_, i) => day(first + i * 7))
  }
  const months = days / 30.4
  const step = [1, 3, 6, 12, 24, 60, 120, 240, 600, 1200].find((n) => months / n <= most) ?? 6000
  const ticks: Tick[] = []
  const start = new Date(from * DAY)
  for (let month = start.getUTCFullYear() * 12 + Math.ceil((start.getUTCMonth() + (start.getUTCDate() > 1 ? 1 : 0)) / step) * step; ; month += step) {
    const at = Date.UTC(Math.floor(month / 12), month % 12, 1) / DAY
    if (at >= to) return ticks
    ticks.push({ at, text: step >= 12 ? String(Math.floor(month / 12)) : `${Math.floor(month / 12)}-${pad((month % 12) + 1)}` })
  }
}

function day(at: number): Tick {
  const date = new Date(at * DAY)
  return { at, text: `${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` }
}

/** Round numbers from below `from` to above `to`, about `count` steps. */
export function numberTicks(from: number, to: number, count: number): Tick[] {
  const rough = (to - from || Math.abs(to) || 1) / count
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = power * [1, 2, 2.5, 5, 10].find((n) => n * power >= rough * 0.999)!
  const first = Math.floor(from / step + 1e-9)
  const last = Math.ceil(to / step - 1e-9)
  return Array.from({ length: Math.max(1, last - first) + 1 }, (_, i) => ({ at: (first + i) * step, text: amount((first + i) * step) }))
}

const UNITS: [number, string][] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e4, 'k']]

/** A number short enough for a label: 12.5k. */
export function amount(value: number): string {
  const size = Math.abs(value)
  const unit = UNITS.find(([least]) => size >= least)
  const [by, letter] = unit ? [unit[1] === 'k' ? 1000 : unit[0], unit[1]] : [1, '']
  return String(Number((value / by).toPrecision(size / by >= 1000 ? 4 : 3))) + letter
}
