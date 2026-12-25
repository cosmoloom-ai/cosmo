/** Numbers along an axis. */

export interface Tick {
  at: number
  text: string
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
