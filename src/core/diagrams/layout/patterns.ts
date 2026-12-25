/** Layouts that are more than layers: trees, maps, rings, lanes, boards, branches and molecules. Each gives every box its place, and frames their size. */

import { Rect } from '../geometry'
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
    case 'mind-map':
      return mindMap(d)
    case 'ring':
      return ring(d)
    case 'lanes':
      return lanes(d)
    case 'board':
      return board(d, Infinity)
    case 'board-2':
      return board(d, 2)
    case 'board-3':
      return board(d, 3)
    case 'board-5':
      return board(d, 5)
    case 'canvas':
      return canvas(d)
    case 'branches':
      return branches(d)
    case 'bonds':
      return bonds(d)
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

const extent = (places: Places, size: Map<string, Size>): Rect => Rect.bounds([...places].map(([id, p]) => ({ x: p.x, y: p.y, w: p.w ?? size.get(id)!.w, h: p.h ?? size.get(id)!.h }))) ?? { x: 0, y: 0, w: 0, h: 0 }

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
  for (const { source, target, type } of d.edges) {
    if (type === 'assists' || !byId.has(source) || !byId.has(target) || parent.has(target) || isAbove(target, source)) continue
    parent.set(target, source)
    const list = children.get(source)
    if (list) list.push(byId.get(target)!)
    else children.set(source, [byId.get(target)!])
  }
  return { roots: d.nodes.filter((n) => !parent.has(n.id)), children }
}

/** A tree along one axis: `cross` places siblings beside each other, `main` ranks behind each other. */
function grown({ children }: Branches, root: Node, size: Map<string, Size>, isDown: boolean, gap: number, rank: number): { at: Map<string, Pos>; size: Size } {
  const across = (n: Node): number => { const s = size.get(n.id)!; return isDown ? s.w : s.h }
  const along = (n: Node): number => { const s = size.get(n.id)!; return isDown ? s.h : s.w }
  const ranks: number[] = []
  const measure = (n: Node, depth: number): void => {
    ranks[depth] = Math.max(ranks[depth] ?? 0, along(n))
    for (const child of children.get(n.id) ?? []) measure(child, depth + 1)
  }
  measure(root, 0)
  const starts = ranks.reduce<number[]>((all, _, i) => [...all, i ? all[i - 1]! + ranks[i - 1]! + rank : 0], [])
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

/** Who only helps another box stands beside it, and not in the tree. */
function helpersOf(d: Diagram): Map<string, Node[]> {
  const byId = new Map(d.nodes.map((n) => [n.id, n]))
  const inTree = new Set(d.edges.flatMap((e) => (e.type === 'assists' ? [] : [e.source, e.target])))
  const taken = new Set<string>()
  const helpers = new Map<string, Node[]>()
  for (const { source, target, type } of d.edges) {
    if (type !== 'assists') continue
    const [helper, of] = inTree.has(source) ? [target, source] : [source, target]
    if (inTree.has(helper) || taken.has(helper) || taken.has(of) || !byId.has(helper) || !byId.has(of) || helper === of) continue
    taken.add(helper)
    helpers.set(of, [...(helpers.get(of) ?? []), byId.get(helper)!])
  }
  return helpers
}

function tree(d: Diagram): Places {
  const own = sizesOf(d.nodes)
  const helpers = helpersOf(d)
  const aside = new Set([...helpers.values()].flat())
  const all = forest({ ...d, nodes: d.nodes.filter((n) => !aside.has(n)) })
  /** With room for helpers at both sides, so that a box stays above the middle of what is below it. */
  const roomy = (isDown: boolean): Map<string, Size> => new Map([...own].map(([id, { w, h }]) => {
    const more = (helpers.get(id) ?? []).reduce((sum, n) => sum + (isDown ? own.get(n.id)!.w : own.get(n.id)!.h) + 30, 0)
    return [id, isDown ? { w: w + 2 * more, h } : { w, h: h + 2 * more }]
  }))
  const drawn = (isDown: boolean): { places: Places; size: Size } => {
    const places: Places = new Map()
    const size = helpers.size ? roomy(isDown) : own
    let next = 0
    let deep = 0
    for (const root of all.roots) {
      const one = grown(all, root, size, isDown, isDown ? 28 : 20, RANK)
      for (const [id, p] of one.at) places.set(id, isDown ? { x: p.x + next, y: p.y } : { x: p.x, y: p.y + next })
      next += (isDown ? one.size.w : one.size.h) + 60
      deep = Math.max(deep, isDown ? one.size.h : one.size.w)
    }
    for (const [id, beside] of helpers) {
      const [p, { w, h }, wide] = [places.get(id), own.get(id)!, size.get(id)!]
      if (!p) continue
      const at = { x: p.x + (wide.w - w) / 2, y: p.y + (wide.h - h) / 2 }
      places.set(id, at)
      let after = isDown ? at.x + w + 30 : at.y + h + 30
      for (const n of beside) {
        const s = own.get(n.id)!
        places.set(n.id, isDown ? { x: after, y: at.y + (h - s.h) / 2 } : { x: at.x + (w - s.w) / 2, y: after })
        after += (isDown ? s.w : s.h) + 30
      }
    }
    return { places, size: isDown ? { w: next, h: deep } : { w: deep, h: next } }
  }
  const [down, right] = [drawn(true), drawn(false)]
  return fitZoom(right.size) > fitZoom(down.size) * 1.25 ? right.places : down.places
}

function mindMap(d: Diagram): Places {
  const all = forest(d)
  const size = sizesOf(d.nodes)
  const count = (n: Node): number => (all.children.get(n.id) ?? []).reduce((sum, child) => sum + count(child), 1)
  const root = all.roots.find((n) => n.type === 'topic') ?? all.roots.toSorted((a, b) => count(b) - count(a))[0]!
  const places: Places = new Map()
  /** Everything a side holds, as a tree whose root is the subject. */
  const side = (branchesOf: Node[]): ReturnType<typeof grown> => grown({ roots: [], children: new Map([...all.children, [root.id, branchesOf]]) }, root, size, false, 18, 64)
  const first = all.children.get(root.id) ?? []
  const half = first.reduce((sum, n) => sum + count(n), 0) / 2
  let so = 0
  const right = first.filter((n) => { so += count(n); return so - count(n) / 2 <= half || first.length < 3 })
  const left = first.filter((n) => !right.includes(n))
  const { w, h } = size.get(root.id)!
  for (const [branchesOf, isLeft] of [[right, false], [left, true]] as const) {
    if (!branchesOf.length && isLeft) continue
    const { at } = side(branchesOf)
    const own = at.get(root.id)!
    for (const [id, p] of at) places.set(id, { x: isLeft ? w - (p.x + size.get(id)!.w) : p.x, y: p.y - own.y })
  }
  places.set(root.id, { x: 0, y: 0 })
  let y = Math.max(h, Rect.bottom(extent(places, size))) + 60
  for (const other of all.roots) {
    if (other === root) continue
    const one = grown(all, other, size, false, 18, 64)
    for (const [id, p] of one.at) places.set(id, { x: p.x, y: p.y + y })
    y += one.size.h + GAP
  }
  return places
}

// ---- rings -----------------------------------------------------------------

function ring(d: Diagram): Places {
  const size = sizesOf(d.nodes)
  const linked = new Set(d.edges.flatMap(({ source, target }) => [source, target]))
  const members = d.nodes.filter((n) => linked.has(n.id) || n.type !== 'note')
  // Around in the direction of the lines.
  const order: Node[] = []
  const left = new Map(members.map((n) => [n.id, n]))
  let next: Node | undefined = members[0]
  while (next) {
    order.push(next)
    left.delete(next.id)
    const from: string = next.id
    next = d.edges.flatMap((e) => (e.source === from ? (left.get(e.target) ?? []) : []))[0] ?? left.values().next().value
  }
  const placesAt = (radius: number): Rect[] => order.map((n, i) => {
    const angle = (i / order.length) * 2 * Math.PI - Math.PI / 2
    const { w, h } = size.get(n.id)!
    return Rect.around({ x: Math.cos(angle) * radius * 1.35, y: Math.sin(angle) * radius }, w, h)
  })
  let radius = order.length < 2 ? 0 : 120
  let rects = placesAt(radius)
  while (rects.some((a, i) => rects.slice(i + 1).some((b) => Rect.intersects(Rect.inflate(a, 26), Rect.inflate(b, 26))))) rects = placesAt((radius += 20))
  const places: Places = new Map(order.map((n, i) => [n.id, { x: rects[i]!.x, y: rects[i]!.y }]))
  below(d, d.nodes.filter((n) => !places.has(n.id)), places, Rect.bottom(extent(places, size)) + GAP)
  return places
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

function board(d: Diagram, perRow: number): Places {
  const size = sizesOf(d.nodes)
  const nested = nestedIn(d)
  const columns = (nested.get('') ?? []).filter(isContainer).map((frame) => column(d, frame, nested, size))
  const places: Places = new Map()
  const wide = Math.max(0, ...columns.map((c) => c.size.w))
  let y = 0
  for (let i = 0; i < columns.length; i += perRow) {
    const row = columns.slice(i, perRow === Infinity ? undefined : i + perRow)
    const high = Math.max(...row.map((c) => c.size.h))
    row.forEach((c, k) => put(places, c, k * (wide + 24), y, { w: wide, h: high }))
    y += high + 24
    if (perRow === Infinity) break
  }
  below(d, (nested.get('') ?? []).filter((n) => !isContainer(n)), places, y ? y + 36 : 0)
  return places
}

/** Where the nine fields of a business model stand: column, row, columns and rows they take; the last two share a row. */
const FIELDS = [[0, 0, 2], [1, 0, 1], [1, 1, 1], [2, 0, 2], [3, 0, 1], [3, 1, 1], [4, 0, 2]] as const

function canvas(d: Diagram): Places {
  const size = sizesOf(d.nodes)
  const nested = nestedIn(d)
  const columns = (nested.get('') ?? []).filter(isContainer).map((frame) => column(d, frame, nested, size))
  if (columns.length < 9) return board(d, 5)
  const places: Places = new Map()
  const gap = 12
  const wide = Math.max(...columns.map((c) => c.size.w))
  const high = (row: number): number => Math.max(...FIELDS.flatMap(([, at, rows], i) => (at === row && rows === 1 ? columns[i]!.size.h : [])))
  const tall = Math.max(...FIELDS.flatMap(([, , rows], i) => (rows === 2 ? columns[i]!.size.h : [])))
  const top = high(0)
  const lower = Math.max(high(1), tall - top - gap)
  FIELDS.forEach(([x, row, rows], i) => put(places, columns[i]!, x * (wide + gap), row * (top + gap), { w: wide, h: rows === 2 ? top + gap + lower : row ? lower : top }))
  const y = top + lower + 2 * gap
  const half = (5 * wide + 3 * gap) / 2
  const last = Math.max(columns[7]!.size.h, columns[8]!.size.h)
  put(places, columns[7]!, 0, y, { w: half, h: last })
  put(places, columns[8]!, half + gap, y, { w: half, h: last })
  let next = y + last + gap
  for (const more of columns.slice(9)) {
    put(places, more, 0, next, more.size)
    next += more.size.h + gap
  }
  below(d, (nested.get('') ?? []).filter((n) => !isContainer(n)), places, next + GAP)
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

// ---- molecules -------------------------------------------------------------

const BOND = 62

/** Atoms pulled to the length of their bonds and to angles of 120° between them, and pushed off all others. */
function bonds(d: Diagram): Places {
  const size = sizesOf(d.nodes)
  const linked = new Set(d.edges.flatMap(({ source, target }) => [source, target]))
  const atoms = d.nodes.filter((n) => linked.has(n.id))
  const number = new Map(atoms.map((n, i) => [n.id, i]))
  const near = atoms.map(() => new Set<number>())
  for (const { source, target } of d.edges) {
    const [a, b] = [number.get(source), number.get(target)]
    if (a === undefined || b === undefined || a === b) continue
    near[a]!.add(b)
    near[b]!.add(a)
  }
  const at = atoms.map((_, i) => ({ x: Math.cos(i * 2.4) * BOND * Math.sqrt(i + 0.5), y: Math.sin(i * 2.4) * BOND * Math.sqrt(i + 0.5) }))
  const wanted = (a: number, b: number): number | null => (near[a]!.has(b) ? BOND : [...near[a]!].some((c) => near[b]!.has(c)) ? BOND * Math.sqrt(3) : null)
  const target = atoms.map((_, a) => atoms.map((__, b) => wanted(a, b)))
  const rounds = Math.min(600, Math.ceil(60_000 / Math.max(1, atoms.length)))
  for (let round = 0; round < rounds; round++) {
    const heat = 0.32 * (1 - round / rounds) + 0.04
    for (let a = 0; a < atoms.length; a++) {
      for (let b = a + 1; b < atoms.length; b++) {
        const length = target[a]![b]!
        const [dx, dy] = [at[b]!.x - at[a]!.x, at[b]!.y - at[a]!.y]
        const far = Math.hypot(dx, dy) || 0.01
        const off = length === null ? Math.min(0, far - BOND * 2.1) * 0.35 : (far - length) * (length === BOND ? 1 : 0.5)
        const [px, py] = [(dx / far) * off * heat, (dy / far) * off * heat]
        at[a]!.x += px
        at[a]!.y += py
        at[b]!.x -= px
        at[b]!.y -= py
      }
    }
  }
  // Turned until the first bond stands as bonds are drawn, at a multiple of 30°.
  const first = d.edges.find((e) => number.has(e.source) && number.has(e.target) && e.source !== e.target)
  if (first) {
    const [a, b] = [at[number.get(first.source)!]!, at[number.get(first.target)!]!]
    const angle = Math.atan2(b.y - a.y, b.x - a.x)
    const by = Math.round((angle - Math.PI / 6) / (Math.PI / 3)) * (Math.PI / 3) + Math.PI / 6 - angle
    for (const p of at) Object.assign(p, { x: p.x * Math.cos(by) - p.y * Math.sin(by), y: p.x * Math.sin(by) + p.y * Math.cos(by) })
  }
  const boxes = (scale: number): Rect[] => atoms.map((n, i) => Rect.around({ x: at[i]!.x * scale, y: at[i]!.y * scale }, size.get(n.id)!.w, size.get(n.id)!.h))
  let scale = 1
  let rects = boxes(scale)
  while (scale < 40 && rects.some((a, i) => rects.slice(i + 1).some((b) => Rect.intersects(Rect.inflate(a, 5), Rect.inflate(b, 5))))) rects = boxes((scale *= 1.12))
  const places: Places = new Map(atoms.map((n, i) => [n.id, { x: rects[i]!.x, y: rects[i]!.y }]))
  below(d, d.nodes.filter((n) => !linked.has(n.id)), places, atoms.length ? Rect.bottom(extent(places, size)) + GAP : 0)
  return places
}
