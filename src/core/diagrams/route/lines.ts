/** The free lines beside the boxes, on which edges run: along each side of each box, as far as nothing is in the way. */

import { isSideways, OUTWARD, Rect, type Side } from '../geometry'
import type { End } from './types'

/** Distance an edge keeps from a box; less between boxes that are close together. */
const MARGIN = 14
/** Room around the drawing for edges that go around it. */
const OUTSIDE = 60

/** A horizontal (or vertical) line at y (x) = `at`, free between `from` and `to`. */
export interface Line {
  sideways: boolean
  at: number
  from: number
  to: number
  /** Lines of the other direction that cross it. */
  crossing: Line[] | null
  /** Places the present search has been at on this line, with their cost. */
  visits: { search: number; at: number[]; cost: number[] }
}

const newLine = (sideways: boolean, at: number, from: number, to: number): Line => ({
  sideways,
  at,
  from,
  to,
  crossing: null,
  visits: { search: 0, at: [], cost: [] },
})

/** An obstacle seen along one axis: it blocks lines between `low` and `high` from `start` to `end`. */
interface Blocker {
  low: number
  high: number
  start: number
  end: number
}

export class FreeLines {
  /** Lines by direction (sideways first), sorted by `at`. */
  private readonly lines: [Line[], Line[]]
  private readonly blockers: [StripIndex, StripIndex]
  private readonly bounds: Rect

  constructor(boxes: readonly Rect[]) {
    const inflated = withMargins(boxes)
    this.bounds = Rect.inflate(Rect.bounds(inflated) ?? { x: 0, y: 0, w: 0, h: 0 }, OUTSIDE)
    this.blockers = [
      new StripIndex(inflated.map((r) => ({ low: r.y, high: r.y + r.h, start: r.x, end: r.x + r.w }))),
      new StripIndex(inflated.map((r) => ({ low: r.x, high: r.x + r.w, start: r.y, end: r.y + r.h }))),
    ]
    this.lines = [this.along(inflated, true), this.along(inflated, false)]
  }

  /** The line straight out of an end, from where an edge may first turn. */
  ray(end: End): Line {
    const sideways = isSideways(end.side)
    const forward = OUTWARD[end.side].x + OUTWARD[end.side].y > 0
    const [at, tip] = sideways ? [end.at.y, end.at.x] : [end.at.x, end.at.y]
    const strip = this.blockers[sideways ? 0 : 1]
    // the end's own box blocks up to its margin: that is where the free part begins
    const free = strip.leave(at, tip, forward, MARGIN)
    const reach = strip.reach(at, free, forward, this.limit(sideways, forward))
    return forward ? newLine(sideways, at, free, reach) : newLine(sideways, at, reach, free)
  }

  /** The lines that cross `line`. */
  crossing(line: Line): Line[] {
    if (line.crossing) return line.crossing
    const others = this.lines[line.sideways ? 1 : 0]
    const found: Line[] = []
    for (let i = lowerBound(others, line.from, (l) => l.at); i < others.length && others[i]!.at <= line.to; i++) {
      const other = others[i]!
      if (other.from <= line.at && line.at <= other.to) found.push(other)
    }
    return (line.crossing = found)
  }

  private limit(sideways: boolean, forward: boolean): number {
    const { x, y, w, h } = this.bounds
    return sideways ? (forward ? x + w : x) : forward ? y + h : y
  }

  private along(boxes: readonly Rect[], sideways: boolean): Line[] {
    const strip = this.blockers[sideways ? 0 : 1]
    const lines = new Map<string, Line>()
    const add = (at: number, corner: number): void => {
      if (strip.blocked(at, corner)) return
      const from = strip.reach(at, corner, false, this.limit(sideways, false))
      const key = `${at} ${from}`
      if (!lines.has(key)) lines.set(key, newLine(sideways, at, from, strip.reach(at, corner, true, this.limit(sideways, true))))
    }
    for (const r of boxes) {
      const [low, high, start, end] = sideways ? [r.y, r.y + r.h, r.x, r.x + r.w] : [r.x, r.x + r.w, r.y, r.y + r.h]
      for (const at of [low, high]) for (const corner of [start, end]) add(at, corner)
    }
    return [...lines.values()].sort((a, b) => a.at - b.at || a.from - b.from)
  }
}

/** The boxes with their margins, which never reach past the middle between two boxes. */
function withMargins(boxes: readonly Rect[]): Rect[] {
  const byLeft = boxes.map((r) => ({ r, m: { l: MARGIN, r: MARGIN, t: MARGIN, b: MARGIN } as Record<Side, number> })).sort((a, b) => a.r.x - b.r.x)
  byLeft.forEach((a, i) => {
    for (let k = i + 1; k < byLeft.length; k++) {
      const b = byLeft[k]!
      if (b.r.x > a.r.x + a.r.w + 2 * MARGIN) break
      const across = b.r.x - (a.r.x + a.r.w)
      const [upper, lower] = a.r.y <= b.r.y ? [a, b] : [b, a]
      const down = lower.r.y - (upper.r.y + upper.r.h)
      if (across >= 2 * MARGIN || down >= 2 * MARGIN) continue
      if (across >= down && across > 0) {
        a.m.r = Math.min(a.m.r, across / 2)
        b.m.l = Math.min(b.m.l, across / 2)
      } else if (down > 0) {
        upper.m.b = Math.min(upper.m.b, down / 2)
        lower.m.t = Math.min(lower.m.t, down / 2)
      }
    }
  })
  return byLeft.map(({ r, m }) => ({ x: r.x - m.l, y: r.y - m.t, w: r.w + m.l + m.r, h: r.h + m.t + m.b }))
}

const STRIP = 100

/** Obstacles by the strips across the lines that they cover, sorted along the lines. */
class StripIndex {
  private readonly strips = new Map<number, Blocker[]>()

  constructor(blockers: Blocker[]) {
    for (const b of blockers.sort((x, y) => x.start - y.start)) {
      for (let s = Math.floor(b.low / STRIP); s <= Math.floor(b.high / STRIP); s++) {
        const strip = this.strips.get(s)
        if (strip) strip.push(b)
        else this.strips.set(s, [b])
      }
    }
  }

  /** The obstacles a line at `at` runs through. */
  private *hit(at: number): Generator<Blocker> {
    for (const b of this.strips.get(Math.floor(at / STRIP)) ?? []) if (b.low < at && at < b.high) yield b
  }

  blocked(at: number, p: number): boolean {
    for (const b of this.hit(at)) if (b.start < p && p < b.end) return true
    return false
  }

  /** How far a line at `at` runs from `p` before something is in its way. */
  reach(at: number, p: number, forward: boolean, limit: number): number {
    let end = limit
    for (const b of this.hit(at)) {
      if (forward ? b.start >= p && b.start < end : b.end <= p && b.end > end) end = forward ? b.start : b.end
    }
    return end
  }

  /** Where a line from `p` leaves the margin it starts in, at most `most` on. */
  leave(at: number, p: number, forward: boolean, most: number): number {
    let edge = forward ? p + most : p - most
    for (const b of this.hit(at)) {
      if (b.start < p && p < b.end) edge = forward ? Math.min(edge, b.end) : Math.max(edge, b.start)
    }
    return edge
  }
}

function lowerBound<T>(sorted: readonly T[], value: number, key: (item: T) => number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (key(sorted[middle]!) < value) low = middle + 1
    else high = middle
  }
  return low
}
