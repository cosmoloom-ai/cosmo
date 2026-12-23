const DAY = 86_400

/**
 * The clock of a time zone. A wall-clock time is a number too: the seconds from 1970 to a moment a UTC clock would show
 * the same. Times are Unix seconds.
 */
export class Zone {
  private constructor(private readonly offsetAt: (t: number) => number) {}

  /** The zone of an IANA name; this computer's for an empty or unknown one. */
  static of(name: string): Zone {
    const format = name.trim() ? formatOf(name.trim()) : null
    return new Zone(format ? (t) => readOffset(format, t) : (t) => -new Date(t * 1000).getTimezoneOffset() * 60)
  }

  /** What the clock shows at `t`. */
  wall(t: number): number {
    return t + this.offsetAt(t)
  }

  /** When the clock shows `wall`: the first time if it shows it twice; if it skips it, as much later as it skips (RFC 5545). */
  at(wall: number): number {
    const [before, after] = [this.offsetAt(wall - DAY), this.offsetAt(wall + DAY)]
    const first = wall - before
    if (before === after || this.offsetAt(first) === before) return first
    const second = wall - after
    return this.offsetAt(second) === after ? second : first
  }

  /** The stretches of time in which the clock runs through the day that starts at `wall` without being set. */
  stretches(wall: number): { from: number; to: number }[] {
    const [from, to] = [this.at(wall), this.at(wall + DAY)]
    const offset = this.offsetAt(from)
    if (this.offsetAt(to - 1) === offset) return [{ from, to }]
    let [low, high] = [from, to - 1]
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2)
      if (this.offsetAt(middle) === offset) low = middle
      else high = middle
    }
    return [{ from, to: high }, { from: high, to }]
  }
}

/** Whether `name` is an IANA time zone (empty: this computer's). An offset such as `+03:00` is none. */
export const isZone = (name: string): boolean => !name.trim() || formatOf(name.trim()) !== null

const formats = new Map<string, Intl.DateTimeFormat | null>()

function formatOf(name: string): Intl.DateTimeFormat | null {
  let format = formats.get(name)
  if (format === undefined) formats.set(name, (format = makeFormat(name)))
  return format
}

function makeFormat(timeZone: string): Intl.DateTimeFormat | null {
  if (!/^[A-Za-z]/.test(timeZone)) return null
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
  } catch {
    return null
  }
}

/** Seconds east of UTC, from the end of `12/10/2026, GMT-05:00` (`GMT` alone is 0). */
function readOffset(format: Intl.DateTimeFormat, t: number): number {
  const [, sign, h = 0, m = 0, s = 0] = /GMT(?:([+-])(\d+):(\d+)(?::(\d+))?)?$/.exec(format.format(t * 1000)) ?? []
  return (sign === '-' ? -1 : 1) * (Number(h) * 3600 + Number(m) * 60 + Number(s))
}
