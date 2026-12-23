/**
 * Where the labels of the edges go: on their line or just beside it, never over a box or another label while there is any other place,
 * and covering as few other lines as possible.
 */

import { distance, Rect, RectIndex } from '../geometry'
import { labelSize } from '../labels'
import type { Pos, Size } from '../model'
import type { Route } from '../scene/types'
import { polyline, segmentHits } from './path'

/** Room kept between a label and a box, and between two labels. */
const BOX_CLEAR = 4
const LABEL_CLEAR = 2
/** Between the places tried along a line. */
const STEP = 12

/** What makes a place worse; one over a box is only taken when there is no other. */
const ON_BOX = 1e6
const ON_LABEL = 1e4
const ON_LINE = 110
/** The arrow head and the start of the line stay visible. */
const NEAR_END = 300
const BESIDE_LINE = 30
const ON_BEND = 40
const AWAY = 40

/** A place for a label with what it costs before looking at what it covers. */
interface Spot {
  at: Pos
  cost: number
}

interface Segment {
  route: number
  a: Pos
  b: Pos
}

/** Puts a label on every route that has one. */
export function placeLabels(routes: readonly Route[], boxes: readonly Rect[]): void {
  const paths = routes.map(polyline)
  const segments: Segment[] = paths.flatMap((pts, route) => pts.slice(1).map((b, i) => ({ route, a: pts[i]!, b })))
  const lines = new RectIndex(segments.map((s) => Rect.spanning(s.a, s.b)))
  const walls = new RectIndex(boxes.map((r) => Rect.inflate(r, BOX_CLEAR)))
  const labels = new RectIndex()

  /** What covering boxes, labels and other lines at this place costs; stops looking once it is more than `most`. */
  const covered = (area: Rect, route: number, most: number): number => {
    let cost = 0
    walls.near(area, (r) => {
      const on = Rect.overlap(area, r)
      if (on > 0) cost += ON_BOX + on
    })
    if (cost >= most) return cost
    labels.near(area, (r) => {
      const on = Rect.overlap(area, r)
      if (on > 0) cost += ON_LABEL + on
    })
    if (cost >= most) return cost
    lines.near(area, (_, i) => {
      const s = segments[i]!
      if (s.route !== route && segmentHits(s.a, s.b, area)) cost += ON_LINE
    })
    return cost
  }

  const todo = routes.flatMap((r, i) => (r.label && paths[i]!.length > 1 ? [{ r, i, size: labelSize(r.label) }] : []))
  // large labels have the fewest places to go
  todo.sort((a, b) => b.size.w * b.size.h - a.size.w * a.size.h || a.i - b.i)
  for (const { r, i, size } of todo) {
    let best: Spot | null = null
    const consider = (spots: Spot[]): void => {
      for (const spot of spots.sort((a, b) => a.cost - b.cost)) {
        if (best && spot.cost >= best.cost) return
        const cost = spot.cost + covered(Rect.around(spot.at, size.w, size.h), i, best ? best.cost - spot.cost : Infinity)
        if (!best || cost < best.cost) best = { at: spot.at, cost }
      }
    }
    const lengths = paths[i]!.slice(1).map((p, k) => distance(paths[i]![k]!, p))
    consider(spotsAlong(paths[i]!, lengths, size))
    for (let ring = 1; ring <= 12 && best!.cost >= ON_LABEL; ring++) consider(spotsAround(paths[i]!, ring * 14))
    r.label_at = best!.at
    r.label_size = size
    labels.add(Rect.inflate(Rect.around(best!.at, size.w, size.h), LABEL_CLEAR))
  }
}

/** Places on every piece of the path, and beside it. */
function spotsAlong(path: readonly Pos[], lengths: readonly number[], size: Size): Spot[] {
  const total = lengths.reduce((a, b) => a + b, 0)
  const spots: Spot[] = []
  let before = 0
  for (let k = 0; k < lengths.length; k++) {
    const length = lengths[k]!
    if (length >= 1) {
      const a = path[k]!
      const u = { x: (path[k + 1]!.x - a.x) / length, y: (path[k + 1]!.y - a.y) / length }
      const sideways = Math.abs(u.x) >= Math.abs(u.y)
      const [along, beside] = sideways ? [size.w, size.h / 2 + 3] : [size.h, size.w / 2 + 4]
      const bend = along + 8 > length ? ON_BEND : 0
      const add = (t: number): void => {
        const at = { x: a.x + u.x * t, y: a.y + u.y * t }
        const done = before + t
        const cost = bend + Math.abs(done - total / 2) * 0.25 + (Math.min(done, total - done) < along / 2 + 14 ? NEAR_END : 0)
        spots.push({ at, cost })
        for (const s of [-beside, beside]) spots.push({ at: { x: at.x - u.y * s, y: at.y + u.x * s }, cost: cost + BESIDE_LINE + beside * 0.8 })
      }
      add(length / 2)
      for (let d = STEP; d < length / 2; d += STEP) {
        add(length / 2 - d)
        add(length / 2 + d)
      }
    }
    before += length
  }
  return spots.length ? spots : [{ at: path[0]!, cost: 0 }]
}

/** Places on a circle around the middle of every piece, for crowded paths. */
function spotsAround(path: readonly Pos[], radius: number): Spot[] {
  const spots: Spot[] = []
  for (let k = 1; k < path.length; k++) {
    const middle = { x: (path[k - 1]!.x + path[k]!.x) / 2, y: (path[k - 1]!.y + path[k]!.y) / 2 }
    for (let a = 0; a < 16; a++) {
      const angle = (a * Math.PI) / 8
      spots.push({ at: { x: middle.x + radius * Math.cos(angle), y: middle.y + radius * Math.sin(angle) }, cost: AWAY + radius * 0.8 })
    }
  }
  return spots
}
