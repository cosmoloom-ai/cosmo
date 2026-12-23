/** The layered graph of one drawing: boxes on ranks, long edges cut into one piece per rank by dummies. */

import type { Size } from '../model'

/** A link between two boxes (by number); `label` is the room its label needs. */
export interface Link {
  from: number
  to: number
  label?: Size | null
}

/** Along the flow (`main`) and across it (`cross`). */
export interface Axes {
  main: number
  cross: number
}

const axes = (s: Size, horizontal: boolean): Axes => (horizontal ? { main: s.w, cross: s.h } : { main: s.h, cross: s.w })

/** A link pointing down the ranks. */
interface Arc {
  from: number
  to: number
  labels: Axes[]
}

export interface Layered {
  /** Boxes first, then dummies. */
  size: Axes[]
  /** How many of them are boxes. */
  boxes: number
  rank: number[]
  up: number[][]
  down: number[][]
  layers: number[][]
  /** Label rooms of the links that pass each gap between two ranks (one entry per link, 0 without a label). */
  gaps: Axes[][]
}

const DUMMY: Axes = { main: 0, cross: 10 }

/** One arc per pair of linked boxes, none in a cycle: the links that close one, seen from the sources, are turned round. */
function acyclic(n: number, links: readonly Link[], horizontal: boolean): Arc[] {
  const out: { to: number; labels: Axes[] }[][] = Array.from({ length: n }, () => [])
  const incoming = new Int32Array(n)
  const pairs = new Map<number, Axes[]>()
  for (const { from, to, label } of links) {
    if (from === to) continue
    let labels = pairs.get(from * n + to)
    if (!labels) {
      pairs.set(from * n + to, (labels = []))
      out[from]!.push({ to, labels })
      incoming[to]!++
    }
    labels.push(label ? axes(label, horizontal) : { main: 0, cross: 0 })
  }
  const arcs = new Map<number, Arc>()
  const add = (from: number, to: number, labels: Axes[]): void => {
    const arc = arcs.get(from * n + to)
    if (arc) arc.labels.push(...labels)
    else arcs.set(from * n + to, { from, to, labels })
  }
  const NEW = 0
  const OPEN = 1
  const DONE = 2
  const state = new Uint8Array(n)
  const next = new Int32Array(n)
  const visit = (start: number): void => {
    const stack = [start]
    state[start] = OPEN
    while (stack.length) {
      const v = stack.at(-1)!
      const link = out[v]![next[v]!++]
      if (!link) {
        state[v] = DONE
        stack.pop()
      } else if (state[link.to] === OPEN) {
        add(link.to, v, link.labels)
      } else {
        add(v, link.to, link.labels)
        if (state[link.to] === NEW) {
          state[link.to] = OPEN
          stack.push(link.to)
        }
      }
    }
  }
  for (let v = 0; v < n; v++) if (!incoming[v]) visit(v)
  for (let v = 0; v < n; v++) if (state[v] === NEW) visit(v)
  return [...arcs.values()]
}

/** The rank of each box: below everything that points at it, and as close to its neighbours as that allows. */
function assignRanks(n: number, arcs: readonly Arc[]): number[] {
  const succ: number[][] = Array.from({ length: n }, () => [])
  const pred: number[][] = Array.from({ length: n }, () => [])
  for (const { from, to } of arcs) {
    succ[from]!.push(to)
    pred[to]!.push(from)
  }
  const waiting = pred.map((p) => p.length)
  const order: number[] = []
  for (let v = 0; v < n; v++) if (!waiting[v]) order.push(v)
  for (let i = 0; i < order.length; i++) for (const w of succ[order[i]!]!) if (--waiting[w]! === 0) order.push(w)

  const rank = new Array<number>(n).fill(0)
  for (const v of order) for (const w of succ[v]!) rank[w] = Math.max(rank[w]!, rank[v]! + 1)
  // boxes with more links down than up sit just above their targets
  for (const v of order.reverse()) {
    if (succ[v]!.length > pred[v]!.length) rank[v] = Math.max(rank[v]!, Math.min(...succ[v]!.map((w) => rank[w]! - 1)))
  }
  return rank
}

/** Ranks far wider than the drawing should be are cut into rows; boxes that point further down come last, next to their targets. */
function splitWideRanks(rank: number[], arcs: readonly Arc[], sizes: readonly Axes[], gap: number, limit: number): void {
  const members: number[][] = []
  rank.forEach((r, v) => (members[r] ??= []).push(v))
  const hasTargets = new Set(arcs.map((a) => a.from))
  let at = 0
  for (const list of members) {
    const total = list.reduce((sum, v) => sum + sizes[v]!.cross + gap, 0)
    const rows = total > limit * 1.5 ? Math.ceil(total / limit) : 1
    if (rows > 1) list.sort((a, b) => Number(hasTargets.has(a)) - Number(hasTargets.has(b)))
    let used = 0
    let row = 0
    for (const v of list) {
      const w = sizes[v]!.cross + gap
      if (rows > 1 && used + w / 2 > (total / rows) * (row + 1) && row < rows - 1) row++
      rank[v] = at + row
      used += w
    }
    at += row + 1
  }
}

/** Ranks and dummies for `sizes` linked by `links`; ranks wider than about `limit` are cut into rows. */
export function layeredGraph(sizes: readonly Size[], links: readonly Link[], horizontal: boolean, gap: number, limit: number): Layered {
  const n = sizes.length
  const size = sizes.map((s) => axes(s, horizontal))
  const arcs = acyclic(n, links, horizontal)
  const rank = assignRanks(n, arcs)
  splitWideRanks(rank, arcs, size, gap, limit)

  const ranks = Math.max(0, ...rank) + 1
  const up: number[][] = Array.from({ length: n }, () => [])
  const down: number[][] = Array.from({ length: n }, () => [])
  const gaps: Axes[][] = Array.from({ length: ranks }, () => [])
  for (const { from, to, labels } of arcs) {
    const first = rank[from]!
    const last = rank[to]!
    // a long link's label sits about halfway: in the gap before the middle rank, with room beside the boxes of that rank
    const middle = (first + last) >> 1
    gaps[last - first > 1 ? middle - 1 : first]!.push(...labels)
    const labelRoom = Math.max(...labels.map((l) => l.cross))
    let prev = from
    for (let r = first + 1; r < last; r++) {
      const dummy = size.push(r === middle && labelRoom > DUMMY.cross ? { main: 0, cross: labelRoom } : DUMMY) - 1
      rank.push(r)
      up.push([prev])
      down.push([])
      down[prev]!.push(dummy)
      prev = dummy
    }
    down[prev]!.push(to)
    up[to]!.push(prev)
  }
  return { size, boxes: n, rank, up, down, layers: firstOrder(rank, ranks, up, down), gaps }
}

/** Boxes in the order a walk down from the sources meets them, so linked boxes start next to each other. */
function firstOrder(rank: number[], ranks: number, up: number[][], down: number[][]): number[][] {
  const layers: number[][] = Array.from({ length: ranks }, () => [])
  const seen = new Uint8Array(rank.length)
  for (let start = 0; start < rank.length; start++) {
    if (up[start]!.length) continue
    const stack = [start]
    while (stack.length) {
      const v = stack.pop()!
      if (seen[v]) continue
      seen[v] = 1
      layers[rank[v]!]!.push(v)
      for (let i = down[v]!.length - 1; i >= 0; i--) stack.push(down[v]![i]!)
    }
  }
  return layers
}
