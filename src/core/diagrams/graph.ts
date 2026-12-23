/** Which box sits in which frame, and the order of a sequence diagram's messages. */

import { Diagram, type Node } from './model'

/** Frames: zones and trust boundaries always; packages, a use case diagram's `system` and a model's `block` when they list members. */
export function isContainer(n: Node): boolean {
  switch (n.type) {
    case 'zone':
    case 'trust-boundary':
      return true
    case 'package':
    case 'system':
    case 'block':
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
