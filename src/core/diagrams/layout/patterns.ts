/** Layouts that are more than layers: trees, lanes, boards and branches. Each gives every box its place, and frames their size. */

import { isContainer, parentMap, ranksOf, tracksOf } from '../graph'
import type { Layout } from '../kinds'
import { edgeText, labelSize } from '../labels'
import type { Diagram, Node, Pos, Size } from '../model'
import { UNIT_H } from '../contents'
import { frameLook, nodeSize } from '../size'
import { arrangeBoxes } from './pack'
import { fitZoom } from './screen'

export type Places = Map<string, Pos & Partial<Size>>

const GAP = 40
/** Between the ranks of a tree, where its lines turn. */
const RANK = 56

export function arrangePattern(d: Diagram, layout: Layout): Places {
  switch (layout) {
    case 'tree':
      return tree(d)
    case 'lanes':
      return lanes(d)
    case 'board':
      return board(d)
    case 'branches':
      return branches(d)
    case 'free':
      return new Map()
  }
}

const sizesOf = (nodes: readonly Node[]): Map<string, Size> => new Map(nodes.map((n) => [n.id, nodeSize(n)]))

/** Boxes that belong to nothing, in layers of their own below all others. */
function below(d: Diagram, rest: readonly Node[], places: Places, y: number): void {
  if (!rest.length) return
  const number = new Map(rest.map((n, i) => [n.id, i]))
  const links = d.edges.flatMap(({ source, target }) => (number.has(source) && number.has(target) ? [{ from: number.get(source)!, to: number.get(target)! }] : []))
  const { at } = arrangeBoxes(rest.map(nodeSize), links, { horizontal: false, gap: 50, rankGap: 70, wrapBelow: 0 })
  rest.forEach((n, i) => places.set(n.id, { x: at[i]!.x, y: y + at[i]!.y }))
}

// ---- trees -----------------------------------------------------------------

interface Branches {
  roots: Node[]
  children: Map<string, Node[]>
}

/** Every box below the first one that leads to it, in the order of the lines. */
function forest(d: Diagram): Branches {
  const byId = new Map(d.nodes.map((n) => [n.id, n]))
  const parent = new Map<string, string>()
  const children = new Map<string, Node[]>()
  const isAbove = (id: string, of: string): boolean => {
    for (let at: string | undefined = of; at !== undefined; at = parent.get(at)) if (at === id) return true
    return false
  }
  for (const { source, target } of d.edges) {
    if (!byId.has(source) || !byId.has(target) || parent.has(target) || isAbove(target, source)) continue
    parent.set(target, source)
    const list = children.get(source)
    if (list) list.push(byId.get(target)!)
    else children.set(source, [byId.get(target)!])
  }
  return { roots: d.nodes.filter((n) => !parent.has(n.id)), children }
}

/** A tree along one axis: `cross` places siblings beside each other, `main` ranks behind each other. */
function grown({ children }: Branches, root: Node, size: Map<string, Size>, isDown: boolean): { at: Map<string, Pos>; size: Size } {
  const gap = isDown ? 28 : 20
  const across = (n: Node): number => { const s = size.get(n.id)!; return isDown ? s.w : s.h }
  const along = (n: Node): number => { const s = size.get(n.id)!; return isDown ? s.h : s.w }
  const ranks: number[] = []
  const measure = (n: Node, depth: number): void => {
    ranks[depth] = Math.max(ranks[depth] ?? 0, along(n))
    for (const child of children.get(n.id) ?? []) measure(child, depth + 1)
  }
  measure(root, 0)
  const starts = ranks.reduce<number[]>((all, _, i) => [...all, i ? all[i - 1]! + ranks[i - 1]! + RANK : 0], [])
  const at = new Map<string, Pos>()
  const place = (n: Node, depth: number, from: number): number => {
    const own = across(n)
    const below = children.get(n.id) ?? []
    const total = below.reduce((sum, child) => sum + span(child) + gap, -gap)
    const room = Math.max(own, below.length ? total : 0)
    let next = from + (room - total) / 2
    const middles = below.map((child) => {
      const start = next
      next += span(child) + gap
      return place(child, depth + 1, start)
    })
    const middle = middles.length ? (middles[0]! + middles.at(-1)!) / 2 : from + room / 2
    const start = Math.min(Math.max(middle - own / 2, from), from + room - own)
    at.set(n.id, isDown ? { x: start, y: starts[depth]! } : { x: starts[depth]!, y: start })
    return start + own / 2
  }
  const spans = new Map<string, number>()
  const span = (n: Node): number => {
    let own = spans.get(n.id)
    if (own === undefined) spans.set(n.id, (own = Math.max(across(n), (children.get(n.id) ?? []).reduce((sum, child) => sum + span(child) + gap, -gap))))
    return own
  }
  place(root, 0, 0)
  const length = starts.at(-1)! + ranks.at(-1)!
  return { at, size: isDown ? { w: span(root), h: length } : { w: length, h: span(root) } }
}

function tree(d: Diagram): Places {
  const size = sizesOf(d.nodes)
  const all = forest(d)
  const drawn = (isDown: boolean): { places: Places; size: Size } => {
    const places: Places = new Map()
    let next = 0
    let deep = 0
    for (const root of all.roots) {
      const one = grown(all, root, size, isDown)
      for (const [id, p] of one.at) places.set(id, isDown ? { x: p.x + next, y: p.y } : { x: p.x, y: p.y + next })
      next += (isDown ? one.size.w : one.size.h) + 60
      deep = Math.max(deep, isDown ? one.size.h : one.size.w)
    }
    return { places, size: isDown ? { w: next, h: deep } : { w: deep, h: next } }
  }
  const [down, right] = [drawn(true), drawn(false)]
  return fitZoom(right.size) > fitZoom(down.size) * 1.25 ? right.places : down.places
}

// ---- lanes -----------------------------------------------------------------

function lanes(d: Diagram): Places {
  const size = sizesOf(d.nodes)
  const parents = parentMap(d)
  const boxes = d.nodes.filter((n) => !isContainer(n))
  const rank = ranksOf(d, boxes)
  const columns: number[] = []
  const gaps: number[] = []
  for (const n of boxes) columns[rank.get(n.id)!] = Math.max(columns[rank.get(n.id)!] ?? 0, size.get(n.id)!.w)
  for (const e of d.edges) {
    const [from, to] = [rank.get(e.source), rank.get(e.target)]
    const text = edgeText(e)
    if (from === undefined || to === undefined || from === to) continue
    const at = Math.min(from, to)
    gaps[at] = Math.max(gaps[at] ?? 72, text === null ? 0 : labelSize(text).w + 44)
  }
  const starts = Array.from(columns, (_, i) => i).reduce<number[]>((all, i) => [...all, i ? all[i - 1]! + (columns[i - 1] ?? 0) + (gaps[i - 1] ?? 72) : 0], [])
  const wide = (starts.at(-1) ?? 0) + (columns.at(-1) ?? 0)
  const places: Places = new Map()
  const nested = Map.groupBy(d.nodes, (n) => parents.get(n.id) ?? '')
  /** Puts what is directly in a lane at `y`, and gives the height it takes. */
  const fill = (members: readonly Node[], x: number, y: number): number => {
    const stacks = Map.groupBy(members, (n) => rank.get(n.id)!)
    const heights = [...stacks.values()].map((stack) => stack.reduce((sum, n) => sum + size.get(n.id)!.h + 30, -30))
    const high = Math.max(0, ...heights)
    for (const [at, stack] of stacks) {
      let top = y + (high - stack.reduce((sum, n) => sum + size.get(n.id)!.h + 30, -30)) / 2
      for (const n of stack) {
        const { w, h } = size.get(n.id)!
        places.set(n.id, { x: x + starts[at]! + (columns[at]! - w) / 2, y: top })
        top += h + 30
      }
    }
    return high
  }
  const lane = (frame: Node, x: number, y: number, depth: number): number => {
    const { side, top, empty } = frameLook(frame.type)
    const members = nested.get(frame.id) ?? []
    const own = members.filter((n) => !isContainer(n))
    let h = top
    if (own.length) h += fill(own, side * (deepest + 1), y + top) + side
    for (const inner of members.filter(isContainer)) h += lane(inner, x + side, y + h, depth + 1) + (inner === members.at(-1) ? side : 0)
    h = Math.max(h, members.length ? 0 : empty.h)
    places.set(frame.id, { x, y, w: wide + 2 * side * (deepest + 1) - 2 * side * depth, h })
    return h
  }
  const depthOf = (frame: Node): number => Math.max(0, ...(nested.get(frame.id) ?? []).filter(isContainer).map((inner) => 1 + depthOf(inner)))
  const outer = (nested.get('') ?? []).filter(isContainer)
  const deepest = Math.max(0, ...outer.map(depthOf))
  let y = 0
  for (const frame of outer) y += lane(frame, 0, y, 0) + (frame.type === 'lane' ? 0 : GAP)
  const loose = (nested.get('') ?? []).filter((n) => !isContainer(n))
  if (loose.length) fill(loose, 24 * (deepest + 1), y ? y + GAP : 0)
  return places
}

// ---- boards ----------------------------------------------------------------

interface Column {
  frame: Node
  at: Places
  size: Size
}

const CARD_GAP = 22

/** A frame with its cards below each other, from its corner. */
function column(d: Diagram, frame: Node, nested: Map<string, Node[]>, size: Map<string, Size>): Column {
  const { side, top, empty } = frameLook(frame.type)
  const at: Places = new Map()
  const members = nested.get(frame.id) ?? []
  if (frame.type === 'rack') return rack(frame, members, size)
  let y = top
  let w = empty.w
  for (const n of members) {
    const inner = isContainer(n) ? column(d, n, nested, size) : null
    const own = inner?.size ?? size.get(n.id)!
    at.set(n.id, { x: side, y, ...(inner && inner.size) })
    for (const [id, p] of inner?.at ?? []) at.set(id, { ...p, x: p.x + side, y: p.y + y })
    w = Math.max(w, own.w + 2 * side)
    y += own.h + CARD_GAP
  }
  return { frame, at, size: { w, h: Math.max(empty.h, members.length ? y - CARD_GAP + side : 0) } }
}

/** Units on their rails: at their own heights when they say them, else from the top. */
function rack(frame: Node, members: readonly Node[], size: Map<string, Size>): Column {
  const { side, top, empty } = frameLook('rack')
  const units = (n: Node): number => Math.max(1, Math.round(size.get(n.id)!.h / UNIT_H))
  const isSlotted = members.length > 0 && members.every((n) => n.data.slot != null)
  const used = isSlotted ? Math.max(...members.map((n) => n.data.slot! + units(n) - 1)) : members.reduce((sum, n) => sum + units(n), 0)
  const all = Math.max(used, frame.data.units ?? 0)
  const at: Places = new Map()
  let next = 0
  for (const n of members) {
    const above = isSlotted ? all - (n.data.slot! + units(n) - 1) : next
    at.set(n.id, { x: side, y: top + above * UNIT_H })
    next += units(n)
  }
  return { frame, at, size: { w: empty.w, h: all ? top + all * UNIT_H + 20 : empty.h } }
}

function nestedIn(d: Diagram): Map<string, Node[]> {
  const parents = parentMap(d)
  const byId = new Map(d.nodes.map((n, i) => [n.id, i]))
  const nested = Map.groupBy(d.nodes, (n) => parents.get(n.id) ?? '')
  // In the order the frame lists them, which is that of the cards.
  for (const frame of d.nodes) {
    const listed = frame.data.contains ?? []
    nested.get(frame.id)?.sort((a, b) => listed.indexOf(a.id) - listed.indexOf(b.id) || byId.get(a.id)! - byId.get(b.id)!)
  }
  return nested
}

function put(places: Places, { frame, at }: Column, x: number, y: number, size: Size): void {
  places.set(frame.id, { x, y, ...size })
  for (const [id, p] of at) places.set(id, { ...p, x: p.x + x, y: p.y + y })
}

function board(d: Diagram): Places {
  const size = sizesOf(d.nodes)
  const nested = nestedIn(d)
  const columns = (nested.get('') ?? []).filter(isContainer).map((frame) => column(d, frame, nested, size))
  const places: Places = new Map()
  const [w, h] = [Math.max(0, ...columns.map((c) => c.size.w)), Math.max(0, ...columns.map((c) => c.size.h))]
  columns.forEach((c, i) => put(places, c, i * (w + 24), 0, { w, h }))
  below(d, (nested.get('') ?? []).filter((n) => !isContainer(n)), places, columns.length ? h + 60 : 0)
  return places
}

// ---- branches of a repository ----------------------------------------------

function branches(d: Diagram): Places {
  const size = sizesOf(d.nodes)
  const { names, of } = tracksOf(d)
  const commits = d.nodes.filter((n) => n.type !== 'branch' && n.type !== 'note')
  const heads = d.nodes.filter((n) => n.type === 'branch')
  const rank = ranksOf(d, commits)
  const order = commits.map((n, i) => ({ n, i })).sort((a, b) => rank.get(a.n.id)! - rank.get(b.n.id)! || a.i - b.i)
  const row = Math.max(64, ...[...commits, ...heads].map((n) => size.get(n.id)!.h)) + 26
  const rowOf = (n: Node): number => Math.max(0, names.indexOf(of.get(n.id) ?? ''))
  const places: Places = new Map()
  const putOn = (n: Node, x: number): void => void places.set(n.id, { x, y: rowOf(n) * row + (row - size.get(n.id)!.h) / 2 })
  let x = 0
  const seen = new Set<number>()
  for (const n of heads) {
    // Two names on one row stand one behind the other.
    if (seen.has(rowOf(n))) x += Math.max(...heads.map((one) => size.get(one.id)!.w)) + 30
    seen.add(rowOf(n))
    putOn(n, x)
  }
  if (heads.length) x += Math.max(...heads.map((n) => size.get(n.id)!.w)) + 50
  for (const { n } of order) {
    putOn(n, x)
    x += size.get(n.id)!.w + 34
  }
  below(d, d.nodes.filter((n) => n.type === 'note'), places, Math.max(1, names.length) * row + GAP)
  return places
}
