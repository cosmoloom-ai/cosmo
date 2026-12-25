/** Edges that do not run at right angles: straight ones, branches of a map, arcs of a ring; and those of a tree, which share their first part. */

import { Rect } from '../geometry'
import type { Lines } from '../kinds'
import type { Pos } from '../model'
import type { Route } from '../scene/types'
import { faceOf, leaves, onOutline } from './outline'
import { polyline, segmentHits } from './path'
import type { RouteBox } from './types'

/** Between two edges that join the same boxes. */
const APART = 18
/** Room two boxes need between them for the line of a tree to turn. */
const TURN = 20

export interface Pair {
  from: RouteBox
  to: RouteBox
  /** Its number among the edges that join the same two boxes, and how many those are. */
  nth: number
  of: number
}

/** The route, or null when it would lead over a box: then it runs at right angles. */
export function direct(way: Lines, pair: Pair, solid: readonly Rect[], middle: Pos, down: boolean): Drawn | null {
  const { from, to } = pair
  const route = way === 'tree' ? elbow(from, to, down) : way === 'curved' ? branch(from, to) : way === 'arc' ? arc(pair, middle) : straight(pair)
  if (!route) return null
  const pts = polyline(route)
  const isFree = solid.every((r) => r === from.r || r === to.r || !pts.some((p, i) => i > 0 && segmentHits(pts[i - 1]!, p, Rect.inflate(r, 3))))
  return isFree ? route : null
}

type Drawn = Pick<Route, 'pts' | 'curve' | 'src_side' | 'tgt_side'>

const line = (a: Pos, b: Pos): Drawn => ({ pts: [a, { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 }, { x: a.x + ((b.x - a.x) * 2) / 3, y: a.y + ((b.y - a.y) * 2) / 3 }, b], curve: true, src_side: null, tgt_side: null })

function straight({ from, to, nth, of }: Pair): Drawn {
  const [a, b] = [Rect.center(faceOf(from)), Rect.center(faceOf(to))]
  const far = Math.hypot(b.x - a.x, b.y - a.y) || 1
  // Seen from the same end for both directions, so that a way there and one back lie beside each other.
  const sign = from.id < to.id ? 1 : -1
  const aside = (nth - (of - 1) / 2) * APART * sign
  const by = { x: (-(b.y - a.y) / far) * aside, y: ((b.x - a.x) / far) * aside }
  const [start, end] = [leaves(from, b), leaves(to, a)]
  return line({ x: start.x + by.x, y: start.y + by.y }, { x: end.x + by.x, y: end.y + by.y })
}

/** From one side to the facing one, like a branch. */
function branch(from: RouteBox, to: RouteBox): Drawn | null {
  const [a, b] = [faceOf(from), faceOf(to)]
  const isRight = b.x >= a.x + a.w
  if (!isRight && b.x + b.w > a.x) return null
  const [ca, cb] = [Rect.center(a), Rect.center(b)]
  const start = onOutline({ x: isRight ? a.x + a.w : a.x, y: ca.y }, isRight ? 'r' : 'l', a, from.outline)
  const end = onOutline({ x: isRight ? b.x : b.x + b.w, y: cb.y }, isRight ? 'l' : 'r', b, to.outline)
  const bend = (end.x - start.x) / 2
  return { pts: [start, { x: start.x + bend, y: start.y }, { x: end.x - bend, y: end.y }, end], curve: true, src_side: isRight ? 'r' : 'l', tgt_side: isRight ? 'l' : 'r' }
}

/** Around the middle of a ring. */
function arc({ from, to }: Pair, middle: Pos): Drawn {
  const [a, b] = [Rect.center(faceOf(from)), Rect.center(faceOf(to))]
  const chord = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const out = { x: chord.x - middle.x, y: chord.y - middle.y }
  const far = Math.hypot(out.x, out.y)
  if (far < 1) return line(leaves(from, b), leaves(to, a))
  const push = Math.hypot(b.x - a.x, b.y - a.y) * 0.22
  const top = { x: chord.x + (out.x / far) * push, y: chord.y + (out.y / far) * push }
  const [start, end] = [leaves(from, top), leaves(to, top)]
  const towards = (p: Pos): Pos => ({ x: p.x + (top.x - p.x) * 0.75, y: p.y + (top.y - p.y) * 0.75 })
  return { pts: [start, towards(start), towards(end), end], curve: true, src_side: null, tgt_side: null }
}

/** Down out of the middle of a parent and into the middle of its child; edges to children on one height share what they can. */
function elbow(from: RouteBox, to: RouteBox, down: boolean): Drawn | null {
  const [a, b] = [faceOf(from), faceOf(to)]
  const [ca, cb] = [Rect.center(a), Rect.center(b)]
  if (down) {
    const [top, bottom] = [Rect.bottom(from.r), b.y]
    if (bottom - top < TURN) return null
    const start = onOutline({ x: ca.x, y: top }, 'b', from.r, from.outline)
    const end = onOutline({ x: cb.x, y: bottom }, 't', b, to.outline)
    const turn = bottom - Math.min(28, (bottom - top) / 2)
    return { pts: Math.abs(ca.x - cb.x) < 1 ? [start, { x: start.x, y: end.y }] : [start, { x: ca.x, y: turn }, { x: cb.x, y: turn }, end], curve: false, src_side: 'b', tgt_side: 't' }
  }
  const [left, right] = [a.x + a.w, b.x]
  if (right - left < TURN) return null
  const start = onOutline({ x: left, y: ca.y }, 'r', a, from.outline)
  const end = onOutline({ x: right, y: cb.y }, 'l', b, to.outline)
  const turn = right - Math.min(28, (right - left) / 2)
  return { pts: Math.abs(ca.y - cb.y) < 1 ? [start, { x: end.x, y: start.y }] : [start, { x: turn, y: ca.y }, { x: turn, y: cb.y }, end], curve: false, src_side: 'r', tgt_side: 'l' }
}
