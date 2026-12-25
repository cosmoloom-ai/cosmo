/** Which box sits in which frame, and the order of a sequence diagram's messages. */

import { Diagram, type Node } from './model'

/** Types that are frames even with nothing in them. */
const FRAMES = new Set(['zone', 'trust-boundary', 'lane', 'rack', 'structure', 'column', 'activity', 'section', 'room', 'browser-window', 'phone-screen'])

/** Frames: zones, lanes, columns and the like always; packages, a use case diagram's `system` and a model's `block` when they list members. */
export function isContainer(n: Node): boolean {
  if (FRAMES.has(n.type)) return true
  switch (n.type) {
    case 'package':
    case 'system':
    case 'block':
    case 'panel':
      return !!n.data.contains?.length
    default:
      return false
  }
}

/** Child id → the id of its frame. */
export type Parents = Map<string, string>

/** The frame that lists each node in `data.contains` (the first one wins; a frame never ends up inside itself). */
export function parentMap(d: Diagram): Parents {
  const ids = new Set(d.nodes.map((n) => n.id))
  const parents: Parents = new Map()
  for (const frame of d.nodes) {
    if (!isContainer(frame)) continue
    for (const child of frame.data.contains ?? []) {
      if (ids.has(child) && child !== frame.id && !parents.has(child) && !ancestors(parents, frame.id).includes(child)) parents.set(child, frame.id)
    }
  }
  return parents
}

/** The frames around a node, innermost first. */
export function ancestors(parents: Parents, id: string): string[] {
  const out: string[] = []
  for (let p = parents.get(id); p !== undefined; p = parents.get(p)) out.push(p)
  return out
}

/** Nesting depth of a node (0 = top level). */
export const depth = (parents: Parents, id: string): number => ancestors(parents, id).length

/** Ids of every node inside a frame, at any depth. */
export function membersOf(d: Diagram, frame: string): string[] {
  const parents = parentMap(d)
  return d.nodes.filter((n) => ancestors(parents, n.id).includes(frame)).map((n) => n.id)
}

/** Messages of a sequence diagram (indices of `d.edges`) in display order; those without a number come last, in file order. */
export function sortedMessages(d: Diagram): number[] {
  const order = (i: number): number => d.edges[i]!.data.order ?? Infinity
  return d.edges.map((_, i) => i).sort((a, b) => (order(a) === order(b) ? a - b : order(a) - order(b)))
}

/** Numbers the messages 1..n in their display order. */
export function renumber(d: Diagram): void {
  sortedMessages(d).forEach((edge, k) => {
    d.edges[edge]!.data.order = k + 1
  })
}

/** gitflow: the branches in the order of the file, and the one of every commit: its own, or that of the commit before it. */
export function tracksOf(d: Diagram): { names: string[]; of: Map<string, string> } {
  const of = new Map<string, string>()
  for (const n of d.nodes) if (n.type === 'branch' || n.data.branch) of.set(n.id, n.data.branch || n.label)
  const next = Map.groupBy(d.edges, (e) => e.source)
  const known = [...of.keys()]
  // What is found last goes first, so that a commit keeps to the line it follows.
  for (let id = known.shift(); id !== undefined; id = known.shift()) {
    for (const { target, type } of next.get(id) ?? []) {
      if (type === 'merges' || of.has(target)) continue
      of.set(target, of.get(id)!)
      known.push(target)
    }
  }
  return { names: [...new Set(d.nodes.flatMap((n) => of.get(n.id) ?? []))], of }
}

/** Mind maps: which branch of the subject each box is on. */
export function limbsOf(d: Diagram): Map<string, number> {
  const next = Map.groupBy(d.edges, (e) => e.source)
  const entered = new Set(d.edges.map((e) => e.target))
  const subject = d.nodes.find((n) => n.type === 'topic') ?? d.nodes.find((n) => !entered.has(n.id))
  const limbs = new Map<string, number>()
  if (!subject) return limbs
  const mark = (id: string, limb: number): void => {
    if (id === subject.id || limbs.has(id)) return
    limbs.set(id, limb)
    for (const e of next.get(id) ?? []) mark(e.target, limb)
  }
  ;(next.get(subject.id) ?? []).forEach((e, i) => mark(e.target, i))
  return limbs
}

/** How many steps lead to each box; lines that close a circle do not count. */
export function ranksOf(d: Diagram, nodes: readonly Node[]): Map<string, number> {
  const next = Map.groupBy(d.edges, (e) => e.source)
  const rank = new Map<string, number>()
  const open = new Set<string>()
  const order: string[] = []
  const back = new Set<string>()
  const visit = (id: string): void => {
    open.add(id)
    for (const e of next.get(id) ?? []) {
      if (open.has(e.target)) back.add(e.id)
      else if (!rank.has(e.target)) visit(e.target)
    }
    open.delete(id)
    if (!rank.has(id)) order.push(id)
    rank.set(id, 0)
  }
  const isEntered = new Set(d.edges.map((e) => e.target))
  for (const n of [...nodes.filter((one) => !isEntered.has(one.id)), ...nodes]) if (!rank.has(n.id)) visit(n.id)
  for (const id of order.reverse()) for (const e of next.get(id) ?? []) if (!back.has(e.id) && rank.has(e.target)) rank.set(e.target, Math.max(rank.get(e.target)!, rank.get(id)! + 1))
  return rank
}
