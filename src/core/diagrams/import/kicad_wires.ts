import { Slices } from '../../util/slices'
import type { Joined } from './joined'

interface Point {
  x: number
  y: number
  /** Its number among the things joined into nets. */
  net: number
}

type Axis = 'x' | 'y'

/** Comparisons spent on one sheet; only a sheet full of slanted or overlapping wires needs more. */
const MOST_CHECKS = 20_000_000

/** Thousandths of a millimetre, so that points that should be the same are. */
const exact = (mm: number): number => Math.round(mm * 1000)

/** Where the pins, wires and labels of one sheet touch. The file has only coordinates: what is at one point, or on a wire, is connected. */
export class SheetWires {
  private points = new Map<string, Point>()
  private wires: (readonly [Point, Point])[] = []

  constructor(
    private joined: Joined,
    private sheet: number
  ) {}

  private point(x: number, y: number): Point {
    const key = `${exact(x)}|${exact(y)}`
    let p = this.points.get(key)
    if (!p) this.points.set(key, (p = { x: exact(x), y: exact(y), net: this.joined.number(`${this.sheet}|${key}`) }))
    return p
  }

  /** The number of what is at a point. */
  at(x: number, y: number): number {
    return this.point(x, y).net
  }

  wire(from: readonly [number, number], to: readonly [number, number]): void {
    this.wires.push([this.point(...from), this.point(...to)])
  }

  /** Joins every wire with the points on it; how many wires there was no time for. */
  async join(): Promise<number> {
    const rows = lines(this.points.values(), 'y', 'x')
    const columns = lines(this.points.values(), 'x', 'y')
    const all = [...this.points.values()].sort((a, b) => a.x - b.x)
    const slices = new Slices()
    let checks = 0
    let skipped = 0
    for (const [a, b] of this.wires) {
      this.joined.join(a.net, b.net)
      const [line, axis]: [Point[], Axis] = a.y === b.y ? [rows.get(a.y)!, 'x'] : a.x === b.x ? [columns.get(a.x)!, 'y'] : [all, 'x']
      if (checks > MOST_CHECKS) {
        skipped++
        continue
      }
      const last = Math.max(a[axis], b[axis])
      for (let i = firstFrom(line, axis, Math.min(a[axis], b[axis])); i < line.length && line[i]![axis] <= last; i++) {
        checks++
        if (line !== all || onWire(line[i]!, a, b)) this.joined.join(line[i]!.net, a.net)
      }
      if (slices.over()) await slices.pause()
    }
    return skipped
  }
}

/** The points on each row or column, in order along it. */
function lines(points: Iterable<Point>, by: Axis, along: Axis): Map<number, Point[]> {
  const out = new Map<number, Point[]>()
  for (const p of points) {
    const line = out.get(p[by])
    if (line) line.push(p)
    else out.set(p[by], [p])
  }
  for (const line of out.values()) line.sort((a, b) => a[along] - b[along])
  return out
}

/** The index of the first point at `from` or after it. */
function firstFrom(line: readonly Point[], axis: Axis, from: number): number {
  let low = 0
  let high = line.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (line[middle]![axis] < from) low = middle + 1
    else high = middle
  }
  return low
}

function onWire(p: Point, a: Point, b: Point): boolean {
  if (p.y < Math.min(a.y, b.y) || p.y > Math.max(a.y, b.y)) return false
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  return Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) <= Math.hypot(dx, dy)
}
