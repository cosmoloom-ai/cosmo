/** Geometry of polylines and curves. */

import { distance as between, isSideways, OUTWARD, Rect } from '../geometry'
import type { Pos } from '../model'
import type { Route } from '../scene/types'
import type { End } from './types'

const EPS = 0.01

const cubic = (a: number, b: number, c: number, d: number, t: number): number => {
  const u = 1 - t
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d
}

/** `n + 1` points along a cubic Bézier [start, control, control, end]. */
export function sampleCubic([a, b, c, d]: readonly Pos[], n: number): Pos[] {
  if (!a || !b || !c || !d) return []
  return Array.from({ length: n + 1 }, (_, i) => ({ x: cubic(a.x, b.x, c.x, d.x, i / n), y: cubic(a.y, b.y, c.y, d.y, i / n) }))
}

/** The path of a route as a polyline (curves sampled). */
export const polyline = (r: Pick<Route, 'pts' | 'curve'>): readonly Pos[] => (r.curve ? sampleCubic(r.pts, 24) : r.pts)

function toSegment(p: Pos, a: Pos, b: Pos): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t = length ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

/** Distance from a point to the path of an edge. */
export function distance(r: Route, p: Pos): number {
  const pts = polyline(r)
  let nearest = Infinity
  for (let i = 1; i < pts.length; i++) nearest = Math.min(nearest, toSegment(p, pts[i - 1]!, pts[i]!))
  return nearest
}

/** Direction (unit vector) in which the path runs into its target, or back into its source. */
export function endDirection(pts: readonly Pos[], atTarget: boolean): Pos {
  const from = atTarget ? pts.at(-2) : pts[1]
  const to = atTarget ? pts.at(-1) : pts[0]
  if (!from || !to) return { x: 1, y: 0 }
  const length = Math.max(0.001, between(from, to))
  return { x: (to.x - from.x) / length, y: (to.y - from.y) / length }
}

/** Does the segment a–b touch the inside of `r`? */
export function segmentHits(a: Pos, b: Pos, r: Rect): boolean {
  if (Math.max(a.x, b.x) <= r.x || Math.min(a.x, b.x) >= r.x + r.w || Math.max(a.y, b.y) <= r.y || Math.min(a.y, b.y) >= r.y + r.h) return false
  if (Math.abs(a.x - b.x) < EPS || Math.abs(a.y - b.y) < EPS) return true
  // the corners of the rectangle are not all on one side of the line
  const side = (x: number, y: number): number => Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x))
  const first = side(r.x, r.y)
  return side(r.x + r.w, r.y) !== first || side(r.x, r.y + r.h) !== first || side(r.x + r.w, r.y + r.h) !== first
}

/** The path without repeated points and points on a straight run. */
export function simplify(pts: readonly Pos[]): Pos[] {
  const out: Pos[] = []
  for (const p of pts) {
    const last = out.at(-1)
    if (last && Math.abs(last.x - p.x) < EPS && Math.abs(last.y - p.y) < EPS) continue
    const before = out.at(-2)
    if (last && before && (['x', 'y'] as const).some((axis) => Math.abs(before[axis] - last[axis]) < EPS && Math.abs(last[axis] - p[axis]) < EPS)) out.pop()
    out.push(p)
  }
  return out
}

/** Straight run out of a box before an edge may turn. */
const STUB = 16

/** The way out and back of a U-turn lie closer than this: nothing fits between them that it could lead around. */
const U_TURN = 36

/** The path without U-turns that lead around nothing, as moving its pieces can leave them. */
export function straighten(path: readonly Pos[]): Pos[] {
  let pts = simplify(path)
  for (let i = 0; i + 3 < pts.length; i++) {
    const turned = withoutTurn(pts, i)
    if (!turned) continue
    pts = simplify(turned)
    i = -1
  }
  return pts
}

/** Leaves out the U-turn between the points `i` and `i + 3`; null when there is none, or its ends would have to move. */
function withoutTurn(pts: readonly Pos[], i: number): Pos[] | null {
  const [a, b, c, e] = [pts[i]!, pts[i + 1]!, pts[i + 2]!, pts[i + 3]!]
  const [along, across] = Math.abs(a.x - b.x) < EPS ? (['y', 'x'] as const) : (['x', 'y'] as const)
  const out = b[along] - a[along]
  const back = c[along] - e[along]
  if (Math.abs(b[across] - c[across]) >= U_TURN || out * back <= 0) return null
  // the longer leg covers what is left of both
  const keepOut = Math.abs(out) > Math.abs(back)
  const fixed = keepOut ? i + 3 === pts.length - 1 : i === 0
  const atEnd = keepOut ? i === 0 : i + 3 === pts.length - 1
  if (fixed || (atEnd && Math.abs(a[along] - e[along]) < STUB)) return null
  const middle = keepOut ? [a, { ...b, [along]: e[along] }] : [{ ...c, [along]: a[along] }, e]
  return [...pts.slice(0, i), ...middle, ...pts.slice(i + 4)]
}

/** The plain Z, L or U shape between two ends, whatever is in its way. */
export function plainPath(s: End, t: End): Pos[] {
  const out = (e: End): Pos => ({ x: e.at.x + OUTWARD[e.side].x * STUB, y: e.at.y + OUTWARD[e.side].y * STUB })
  const a = out(s)
  const b = out(t)
  /** Where the middle piece of a Z or U runs: halfway when the ends face each other, else beyond both. */
  const turn = (from: number, to: number, direction: number, facing: boolean): number =>
    facing && (to - from) * direction > 0 ? (from + to) / 2 : direction > 0 ? Math.max(from, to) : Math.min(from, to)
  const middle: Pos[] = []
  if (isSideways(s.side) && isSideways(t.side)) {
    const x = turn(a.x, b.x, OUTWARD[s.side].x, s.side !== t.side)
    middle.push({ x, y: a.y }, { x, y: b.y })
  } else if (!isSideways(s.side) && !isSideways(t.side)) {
    const y = turn(a.y, b.y, OUTWARD[s.side].y, s.side !== t.side)
    middle.push({ x: a.x, y }, { x: b.x, y })
  } else {
    middle.push(isSideways(s.side) ? { x: b.x, y: a.y } : { x: a.x, y: b.y })
  }
  return simplify([s.at, a, ...middle, b, t.at])
}
