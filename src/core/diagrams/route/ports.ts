/** Which side of its boxes an edge uses, and where along the side it sits. */

import { isSideways, Rect, type Side } from '../geometry'
import { isotonic } from '../layout/coordinates'
import { faceOf } from './outline'
import type { EdgeSpec, End, RouteBox } from './types'

/** Between ends on one side. */
const GAP = 16
/** The least distance two ends may have so that an edge gets straight. */
const TIGHT = 9
/** How much an end that runs straight holds its place against its neighbours. */
const STRAIGHT = 8
/** Two boxes this far apart have room for an edge to leave one towards the other and turn. */
const ROOM = 32

/** An edge between two boxes, by its place in the list of edges. */
export interface Connection {
  edge: number
  spec: EdgeSpec
  from: RouteBox
  to: RouteBox
}

export type Sides = [from: Side, to: Side]

const vertical = (a: Rect, b: Rect): Sides => (b.y + b.h / 2 > a.y + a.h / 2 ? ['b', 't'] : ['t', 'b'])
const horizontal = (a: Rect, b: Rect): Sides => (b.x + b.w / 2 > a.x + a.w / 2 ? ['r', 'l'] : ['l', 'r'])

/** Free room between two boxes across and down; negative where they are beside each other. */
const gaps = (a: Rect, b: Rect): { x: number; y: number } => ({
  x: Math.max(b.x - a.x - a.w, a.x - b.x - b.w),
  y: Math.max(b.y - a.y - a.h, a.y - b.y - b.h),
})

/** Does the drawing mostly run down (or up) rather than sideways? Null when neither. */
export function flowsDown(connections: readonly Connection[]): boolean | null {
  let down = 0
  let across = 0
  for (const { from, to } of connections) {
    const gap = gaps(from.r, to.r)
    if (gap.x < 0 && gap.y >= 0) down++
    if (gap.y < 0 && gap.x >= 0) across++
  }
  return down > 1.5 * across ? true : across > 1.5 * down ? false : null
}

/** The facing sides of every pair: the way the drawing runs where both ways are open, else the way they are further apart. */
export function chooseSides(connections: readonly Connection[]): Sides[] {
  const down = flowsDown(connections)
  return connections.map(({ spec, from: { r: a, only: leave }, to: { r: b, only: enter } }) => {
    const gap = gaps(a, b)
    const dx = Math.abs(a.x + a.w / 2 - b.x - b.w / 2)
    const dy = Math.abs(a.y + a.h / 2 - b.y - b.h / 2)
    const wantsDown = gap.x < 0 ? true : gap.y < 0 ? false : (down ?? dx * 0.8 <= dy)
    const goesDown = (spec.downward && b.y > a.y + a.h / 2) || (wantsDown ? gap.y >= ROOM || gap.y >= gap.x : gap.x < ROOM && gap.y > gap.x)
    const [from, to]: Sides = spec.way === 'onward' ? ['r', 'l'] : goesDown ? vertical(a, b) : horizontal(a, b)
    return [spec.src_pin?.side ?? leave ?? from, spec.tgt_pin?.side ?? enter ?? to]
  })
}

/** The part of a side where edges end. */
interface BoxSide {
  from: number
  to: number
  ports: Port[]
}

interface Port {
  side: BoxSide
  /** Position along the side. */
  at: number
  /** What it leads to, along the side: ends on one side are in this order. */
  towards: number
  connection: number
  other: Port | null
}

const middle = (s: BoxSide): number => (s.from + s.to) / 2

/** What the head of a broad arrow takes of its long sides. */
const ARROW_HEAD = 40

/** Edges keep off the corners, and close to the tips of diamonds and the crests of round shapes. */
function usable(box: RouteBox, side: Side): BoxSide {
  const { outline } = box
  const r = faceOf(box)
  const [start, length] = isSideways(side) ? [r.y, r.h] : [r.x, r.w]
  const room = outline === 'rect' ? 16 : outline === 'both-ways' && !isSideways(side) ? ARROW_HEAD : Infinity
  const inset = Math.min(room, length / 4)
  return { from: start + inset, to: start + length - inset, ports: [] }
}

/**
 * Where every edge meets its boxes. Ends that share a side keep their distance, in the order of what they lead to. An edge between
 * sides that are opposite each other runs straight when both have room; the others leave near the middle.
 */
export function placePorts(connections: readonly Connection[], sides: readonly Sides[]): [End, End][] {
  const boxSides = new Map<string, BoxSide>()
  const pair = connections.map(({ spec, from, to }, connection): [Port, Port] => {
    const port = (box: RouteBox, side: Side, other: RouteBox, pin: EdgeSpec['src_pin']): Port => {
      const at = pin && (isSideways(side) ? pin.at.y : pin.at.x)
      const c = Rect.center(other.r)
      const towards = isSideways(side) ? c.y : c.x
      if (at !== null) return { side: { from: at, to: at, ports: [] }, at, towards, connection, other: null }
      const key = `${side}${box.id}`
      let group = boxSides.get(key)
      if (!group) boxSides.set(key, (group = usable(box, side)))
      const p: Port = { side: group, at: middle(group), towards, connection, other: null }
      group.ports.push(p)
      return p
    }
    const [a, b] = sides[connection]!
    const ends: [Port, Port] = [port(from, a, to, spec.src_pin), port(to, b, from, spec.tgt_pin)]
    if (isSideways(a) === isSideways(b)) {
      ends[0].other = ends[1]
      ends[1].other = ends[0]
    }
    return ends
  })

  const groups = [...boxSides.values()]
  for (const g of groups) g.ports.sort((a, b) => a.towards - b.towards || a.connection - b.connection)
  // short sides have the least choice: they settle first, long ones line up with them
  groups.sort((a, b) => a.to - a.from - (b.to - b.from))
  for (let pass = 0; pass < 3; pass++) for (const g of groups) spread(g)
  // a jog of a few pixels looks like a mistake
  for (const [a, b] of pair) if (a.other && Math.abs(a.at - b.at) < GAP && !moveTo(a, b.at)) moveTo(b, a.at)

  return connections.map(({ from, to, spec }, i) => {
    const [a, b] = sides[i]!
    return [
      { side: a, at: spec.src_pin?.at ?? pointOn(from.r, a, pair[i]![0].at) },
      { side: b, at: spec.tgt_pin?.at ?? pointOn(to.r, b, pair[i]![1].at) },
    ]
  })
}

const pointOn = (r: Rect, side: Side, at: number): End['at'] => {
  if (isSideways(side)) return { x: side === 'l' ? r.x : r.x + r.w, y: at }
  return { x: at, y: side === 't' ? r.y : r.y + r.h }
}

/** Puts the ends of a side where they run straight, or else near its middle, as far as their order and distance allow. */
function spread(side: BoxSide): void {
  const { from, to, ports } = side
  const gap = Math.min(GAP, (to - from) / Math.max(1, ports.length - 1))
  const canBeStraight = ({ other }: Port): boolean => !!other && other.side.from <= to && from <= other.side.to
  const wanted = ports.map((p, i) => (canBeStraight(p) ? p.other!.at : middle(side)) - i * gap)
  const fitted = isotonic(
    wanted,
    ports.map((p) => (canBeStraight(p) ? STRAIGHT : 1)),
  )
  const last = to - gap * (ports.length - 1)
  ports.forEach((p, i) => (p.at = Math.min(last, Math.max(from, fitted[i]!)) + i * gap))
}

/** Moves an end when that keeps its distance to the ends beside it. */
function moveTo(port: Port, at: number): boolean {
  const { from, to, ports } = port.side
  const i = ports.indexOf(port)
  // a pin has no neighbours, and does not move
  if (at < Math.max(from, i > 0 ? ports[i - 1]!.at + TIGHT : from) || at > Math.min(to, i + 1 < ports.length ? ports[i + 1]!.at - TIGHT : to)) return false
  port.at = at
  return true
}
