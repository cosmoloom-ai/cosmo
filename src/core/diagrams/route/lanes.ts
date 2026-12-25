/**
 * Edges that share a channel between boxes get lanes of their own: spread evenly around the middle of the channel, in the order in which
 * they cross each other least.
 */

import { Rect, RectIndex } from '../geometry'
import type { Pos } from '../model'
import { straighten } from './path'
import type { RouteBox } from './types'

const LANE = 10
/** Room kept from boxes (for the arrowhead or crow's foot of an edge that ends there) and from the borders of frames, where there is any. */
const CLEAR = 26
const FRAME_CLEAR = 6
/** How far to look for the walls of a channel; one wider than `WIDE` is open ground, where edges stay near their box. */
const REACH = 400
const WIDE = 240
/** The room of a piece that turns back to the side it comes from: further out it would only be longer. */
const NEAR = 60
const EPS = 0.5

/** A piece of a route between two turns that can move sideways; `at` is where it runs, `start`–`end` how far. */
interface Piece {
  route: number
  /** Its first point in the route. */
  point: number
  at: number
  start: number
  end: number
  /** Free room around it. */
  low: number
  high: number
  /** Where the route comes from / goes to at the start and the end: -1 below `at`, 1 above. */
  startTurn: number
  endTurn: number
  lane: number
}

/** Moves the inner pieces of the routes into lanes; the ends stay. */
export function spreadLanes(paths: Pos[][], boxes: readonly RouteBox[]): void {
  const walls = new RectIndex(boxes.map((b) => b.r))
  for (const axis of ['x', 'y', 'x'] as const) {
    const pieces = collect(paths, axis)
    for (const p of pieces) findRoom(p, axis, walls, boxes)
    for (const channel of channels(pieces)) settle(channel, paths, axis)
    paths.forEach((pts, i) => (paths[i] = straighten(pts)))
  }
}

const across = { x: 'y', y: 'x' } as const

function collect(paths: readonly Pos[][], axis: 'x' | 'y'): Piece[] {
  const along = across[axis]
  const pieces: Piece[] = []
  paths.forEach((pts, route) => {
    for (let i = 1; i + 2 < pts.length; i++) {
      const a = pts[i]!
      const b = pts[i + 1]!
      if (Math.abs(a[axis] - b[axis]) > 0.01) continue
      const forward = a[along] <= b[along]
      const before = Math.sign(pts[i - 1]![axis] - a[axis])
      const after = Math.sign(pts[i + 2]![axis] - a[axis])
      pieces.push({
        route,
        point: i,
        at: a[axis],
        start: Math.min(a[along], b[along]),
        end: Math.max(a[along], b[along]),
        low: 0,
        high: 0,
        startTurn: forward ? before : after,
        endTurn: forward ? after : before,
        lane: 0,
      })
    }
  })
  return pieces
}

/** The walls on both sides: boxes, and the borders of frames that run beside the piece. */
function findRoom(p: Piece, axis: 'x' | 'y', walls: RectIndex, boxes: readonly RouteBox[]): void {
  const [side, size, start, length] = axis === 'x' ? (['x', 'w', 'y', 'h'] as const) : (['y', 'h', 'x', 'w'] as const)
  const area: Rect =
    axis === 'x' ? { x: p.at - REACH, y: p.start, w: 2 * REACH, h: p.end - p.start } : { x: p.start, y: p.at - REACH, w: p.end - p.start, h: 2 * REACH }
  let low = p.at - REACH
  let high = p.at + REACH
  let lowClear = 0
  let highClear = 0
  const wall = (at: number, clear: number): void => {
    if (at <= p.at && at > low) {
      low = at
      lowClear = clear
    } else if (at > p.at && at < high) {
      high = at
      highClear = clear
    }
  }
  walls.near(area, (r, i) => {
    if (r[start] >= p.end || r[start] + r[length] <= p.start) return
    if (boxes[i]!.frame) {
      wall(r[side], FRAME_CLEAR)
      wall(r[side] + r[size], FRAME_CLEAR)
    } else if (r[side] + r[size] <= p.at + EPS) wall(r[side] + r[size], CLEAR)
    else if (r[side] >= p.at - EPS) wall(r[side], CLEAR)
  })
  // a narrow channel is shared fairly: a third of it stays free on either side
  const room = high - low
  p.low = low + Math.min(lowClear, room / 3)
  p.high = high - Math.min(highClear, room / 3)
  if (!isLoop(p)) return
  if (p.startTurn < 0) p.high = Math.min(p.high, Math.max(p.at, p.low) + NEAR)
  else p.low = Math.max(p.low, Math.min(p.at, p.high) - NEAR)
}

const isLoop = (p: Piece): boolean => p.startTurn !== 0 && p.startTurn === p.endTurn

/** Pieces that run beside each other in the same room. */
interface Channel {
  pieces: Piece[]
  low: number
  high: number
}

function channels(pieces: Piece[]): Set<Channel> {
  const channelOf = new Map(pieces.map((p) => [p, { pieces: [p], low: p.low, high: p.high }]))
  for (const [a, b] of beside(pieces)) {
    let into = channelOf.get(a)!
    let from = channelOf.get(b)!
    const low = Math.max(into.low, from.low)
    const high = Math.min(into.high, from.high)
    if (into === from || low >= high) continue
    if (into.pieces.length < from.pieces.length) [into, from] = [from, into]
    into.low = low
    into.high = high
    for (const p of from.pieces) {
      into.pieces.push(p)
      channelOf.set(p, into)
    }
  }
  return new Set(channelOf.values())
}

/** Pairs of pieces that overlap along their direction. */
function* beside(pieces: Piece[]): Generator<[Piece, Piece]> {
  const open: Piece[] = []
  for (const p of pieces.sort((a, b) => a.start - b.start)) {
    let kept = 0
    for (const o of open) {
      if (o.end <= p.start + EPS) continue
      open[kept++] = o
      yield [o, p]
    }
    open.length = kept
    open.push(p)
  }
}

/** Negative when `a` belongs below `b` so that their routes cross less; 0 when it makes no difference. */
function order(a: Piece, b: Piece): number {
  let score = 0
  // where one of them starts (ends) beside the other, it must lie on the side it comes from (goes to)
  if (Math.abs(a.start - b.start) < EPS) score += a.startTurn - b.startTurn
  else score += a.start > b.start ? 2 * a.startTurn : -2 * b.startTurn
  if (Math.abs(a.end - b.end) < EPS) score += a.endTurn - b.endTurn
  else score += a.end < b.end ? 2 * a.endTurn : -2 * b.endTurn
  return score
}

/** Gives the pieces of one channel their lanes and moves their routes there. */
function settle({ pieces, low, high }: Channel, paths: readonly Pos[][], axis: 'x' | 'y'): void {
  assignLanes(pieces)
  const lanes = Math.max(...pieces.map((p) => p.lane)) + 1
  const step = lanes > 1 ? Math.min(LANE, (high - low) / (lanes - 1)) : 0
  const half = (step * (lanes - 1)) / 2
  const middle = high - low <= WIDE && !pieces.every(isLoop) ? (low + high) / 2 : pieces.reduce((sum, p) => sum + p.at, 0) / pieces.length
  const first = Math.min(high - half, Math.max(low + half, middle)) - half
  for (const p of pieces) {
    const at = first + p.lane * step
    paths[p.route]![p.point]![axis] = at
    paths[p.route]![p.point + 1]![axis] = at
  }
}

/** The lowest lane for each piece above all pieces that belong below it. */
function assignLanes(pieces: Piece[]): void {
  const above = new Map<Piece, Piece[]>(pieces.map((p) => [p, []]))
  const waiting = new Map<Piece, number>(pieces.map((p) => [p, 0]))
  for (const [a, b] of beside(pieces)) {
    const [lower, upper] = (order(a, b) || a.at - b.at || a.route - b.route) < 0 ? [a, b] : [b, a]
    above.get(lower)!.push(upper)
    waiting.set(upper, waiting.get(upper)! + 1)
  }
  const left = new Set(pieces.sort((a, b) => a.at - b.at || a.route - b.route))
  while (left.size) {
    // a circle of wishes is broken at the piece with the fewest left
    let next: Piece | null = null
    for (const p of left) {
      if (!next || waiting.get(p)! < waiting.get(next)!) next = p
      if (!waiting.get(next)) break
    }
    left.delete(next!)
    for (const p of above.get(next!)!) {
      if (!left.has(p)) continue
      p.lane = Math.max(p.lane, next!.lane + 1)
      waiting.set(p, waiting.get(p)! - 1)
    }
  }
}
