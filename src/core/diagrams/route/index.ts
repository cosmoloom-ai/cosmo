/**
 * Edges as drawn. Every edge leaves its box through the side facing the other one (or its pin) and runs at right angles around the
 * boxes in its way; edges that share a channel get lanes of their own, and labels a place where they cover nothing.
 */

import { Rect } from '../geometry'
import { labelSize } from '../labels'
import type { Route } from '../scene/types'
import { direct, type Pair } from './direct'
import { placeLabels } from './label_spots'
import { spreadLanes } from './lanes'
import { FreeLines } from './lines'
import { meets } from './outline'
import { plainPath, polyline, simplify } from './path'
import { chooseSides, flowsDown, placePorts, type Connection } from './ports'
import { findPath } from './search'
import type { EdgeSpec, RouteBox } from './types'

export { distance, endDirection, sampleCubic } from './path'
export type { EdgeSpec, Outline, PinEnd, RouteBox } from './types'

const emptyRoute = (label: string | null): Route => ({ pts: [], curve: false, label, label_at: null, label_size: { w: 0, h: 0 }, src_side: null, tgt_side: null })

/** Routes every edge (one with an end that does not exist stays empty). `fast` draws plain shapes, whatever is in the way: for dragging. */
export function routeEdges(boxes: readonly RouteBox[], specs: readonly EdgeSpec[], fast: boolean): Route[] {
  const byId = new Map(boxes.map((b) => [b.id, b]))
  const solid = boxes.filter((b) => !b.frame).map((b) => b.r)
  const routes = specs.map((s) => emptyRoute(s.label))
  const connections: Connection[] = []
  const others: Connection[] = []
  specs.forEach((spec, edge) => {
    const from = byId.get(spec.source)
    const to = byId.get(spec.target)
    if (!from || !to) return
    if (from === to) loop(routes[edge]!, from.r)
    else if (spec.curve) bow(routes[edge]!, from.r, to.r, spec.curve, boxes)
    else (spec.way && spec.way !== 'onward' ? others : connections).push({ edge, spec, from, to })
  })
  if (others.length) connections.push(...others.filter(byThemselves(others, routes, boxes, fast)))

  const ends = placePorts(connections, chooseSides(connections))
  const lines = fast ? null : new FreeLines(solid)
  const paths = ends.map(([s, t]) => (lines && findPath(lines, s, t)) ?? plainPath(s, t)).map(simplify)
  if (!fast) spreadLanes(paths, boxes)
  connections.forEach(({ edge, spec, from, to }, i) => {
    const [s, t] = ends[i]!
    const pts = paths[i]!
    if (!spec.src_pin) pts[0] = meets(pts[0]!, s.side, from)
    if (!spec.tgt_pin) pts[pts.length - 1] = meets(pts.at(-1)!, t.side, to)
    Object.assign(routes[edge]!, { pts, src_side: s.side, tgt_side: t.side })
  })
  if (fast) labelMiddles(routes)
  else placeLabels(routes, solid)
  return routes
}

/** Draws the edges that need no way around anything; what is left over runs at right angles. */
function byThemselves(edges: readonly Connection[], routes: Route[], boxes: readonly RouteBox[], fast: boolean): (connection: Connection) => boolean {
  const solid = fast ? [] : boxes.filter((b) => !b.frame).map((b) => b.r)
  const ends = new Set(edges.flatMap(({ from, to }) => [from, to]))
  const middle = Rect.center(Rect.bounds([...ends].map((b) => b.r))!)
  const down = flowsDown(edges) ?? true
  const pairs = Map.groupBy(edges, ({ from, to }) => [from.id, to.id].sort().join('\n'))
  return (connection) => {
    const { from, to, spec, edge } = connection
    const same = pairs.get([from.id, to.id].sort().join('\n'))!
    const pair: Pair = { from, to, nth: same.indexOf(connection), of: same.length }
    const route = direct(spec.way!, pair, solid, middle, down)
    if (route) Object.assign(routes[edge]!, route)
    return !route
  }
}

/** An edge from a box to itself: a loop on its right side. */
function loop(route: Route, r: Rect): void {
  const x = Rect.right(r)
  const y = r.y + r.h / 2
  route.pts = [
    { x, y: y - 12 },
    { x: x + 34, y: y - 12 },
    { x: x + 34, y: y + 12 },
    { x, y: y + 12 },
  ]
  route.src_side = route.tgt_side = 'r'
}

/** A curve beside the boxes between its ends, far enough out to pass them. */
function bow(route: Route, a: Rect, b: Rect, side: 'l' | 'r', boxes: readonly RouteBox[]): void {
  const edge = (r: Rect): number => (side === 'r' ? r.x + r.w : r.x)
  const out = side === 'r' ? 1 : -1
  const start = { x: edge(a), y: a.y + a.h / 2 }
  const end = { x: edge(b), y: b.y + b.h / 2 }
  const span = Rect.spanning(start, end)
  let furthest = Math.max(start.x * out, end.x * out)
  const near = { x: span.x - 60, y: span.y, w: span.w + 120, h: span.h }
  for (const { r, frame } of boxes) if (!frame && r !== a && r !== b && Rect.intersects(r, near)) furthest = Math.max(furthest, edge(r) * out)
  // the middle of the curve is three quarters of the way out to its control points
  const reach = furthest + Math.max(36, Math.min(135, span.h * 0.22))
  const control = (from: number): number => out * (from * out + (reach - from * out) / 0.75)
  route.pts = [start, { x: control(start.x), y: start.y }, { x: control(end.x), y: end.y }, end]
  route.curve = true
  route.src_side = route.tgt_side = side
}

/** Labels at the middle of their paths. */
function labelMiddles(routes: readonly Route[]): void {
  for (const r of routes) {
    const pts = polyline(r)
    if (!r.label || pts.length < 2) continue
    const k = pts.length >> 1
    r.label_at = { x: (pts[k - 1]!.x + pts[k]!.x) / 2, y: (pts[k - 1]!.y + pts[k]!.y) / 2 }
    r.label_size = labelSize(r.label)
  }
}
