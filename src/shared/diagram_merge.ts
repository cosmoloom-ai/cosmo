import type { Diagram } from '../core/diagrams/model'

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => same(item, b[i]))
  if (!isObject(a) || !isObject(b)) return false
  const keys = Object.keys(a).filter((key) => a[key] !== undefined)
  return keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length && keys.every((key) => same(a[key], b[key]))
}

/** Values that only make sense whole: half of one place and half of another is nobody's. */
const WHOLE = new Set(['position', 'size'])

/** A field that both sides may have changed: mine when I changed it, else theirs. */
function mergeField(name: string, base: unknown, mine: unknown, theirs: unknown): unknown {
  if (same(mine, theirs) || same(theirs, base)) return mine
  if (same(mine, base)) return theirs
  if (WHOLE.has(name)) return mine
  if (isObject(mine) && isObject(theirs)) return mergeFields(isObject(base) ? base : {}, mine, theirs)
  if (name === 'contains' && Array.isArray(mine) && Array.isArray(theirs)) return mergeNames(Array.isArray(base) ? base : [], mine, theirs)
  return mine
}

function mergeFields<T extends object>(base: object, mine: T, theirs: object): T {
  const [b, m, t] = [base as Json, mine as Json, theirs as Json]
  const out: Json = {}
  for (const name of new Set([...Object.keys(m), ...Object.keys(t)])) {
    const value = mergeField(name, b[name], m[name], t[name])
    if (value !== undefined) out[name] = value
  }
  return out as T
}

/** A set of names: what either side added is in, what either side took out is not. */
function mergeNames(base: unknown[], mine: unknown[], theirs: unknown[]): unknown[] {
  const kept = mine.filter((name) => !base.includes(name) || theirs.includes(name))
  return [...kept, ...theirs.filter((name) => !base.includes(name) && !mine.includes(name))]
}

interface Named {
  id: string
}

function mergeList<T extends Named>(base: readonly T[], mine: readonly T[], theirs: readonly T[]): T[] {
  const [inBase, inMine, inTheirs] = [base, mine, theirs].map((list) => new Map(list.map((item) => [item.id, item]))) as [Map<string, T>, Map<string, T>, Map<string, T>]
  const pick = (id: string): T | null => {
    const [b, m, t] = [inBase.get(id), inMine.get(id), inTheirs.get(id)]
    if (m && t) return mergeFields(b ?? {}, m, t)
    // Only one side has it: the other took it out, or this side made it. What I changed meanwhile is not thrown away.
    const left = m ?? t!
    return !b || (m && !same(b, m)) ? left : null
  }
  // The order means something (participants, messages): mine when I changed it.
  const shared = (list: readonly T[]): string[] => list.map(({ id }) => id).filter((id) => inBase.has(id) && inMine.has(id))
  const [first, second] = same(shared(base), shared(mine)) ? [theirs, mine] : [mine, theirs]
  const ids = first.map(({ id }) => id)
  const listed = new Set(ids)
  second.forEach(({ id }, i) => {
    if (listed.has(id)) return
    listed.add(id)
    // After the one it follows on its own side.
    const before = second.slice(0, i).findLast((other) => ids.includes(other.id))
    ids.splice(before ? ids.indexOf(before.id) + 1 : ids.length, 0, id)
  })
  return ids.map(pick).filter((item) => item !== null)
}

/**
 * Two changes to one diagram in one: `mine` and `theirs` both started from `base`. Where both changed the same field mine stays, and what
 * I changed stays even when the other side took it out. Undo is the same in other words: from what a step made (`base`), over what is
 * there now (`mine`), back to what was before it (`theirs`).
 */
export function mergeDiagrams(base: Diagram, mine: Diagram, theirs: Diagram): Diagram {
  if (same(mine, base)) return theirs
  if (same(theirs, base) || same(mine, theirs)) return mine
  const { nodes: baseNodes, edges: baseEdges, ...baseRest } = base
  const { nodes: myNodes, edges: myEdges, ...myRest } = mine
  const { nodes: theirNodes, edges: theirEdges, ...theirRest } = theirs
  const nodes = mergeList(baseNodes, myNodes, theirNodes)
  const ids = new Set(nodes.map(({ id }) => id))
  const edges = mergeList(baseEdges, myEdges, theirEdges).filter(({ source, target }) => ids.has(source) && ids.has(target))
  return { ...mergeFields(baseRest, myRest, theirRest), nodes, edges }
}

/** The ids of what differs between two versions. */
export function changedIds(before: Diagram, after: Diagram): string[] {
  const differing = <T extends Named>(old: readonly T[], next: readonly T[]): string[] => {
    const known = new Map(old.map((item) => [item.id, item]))
    return next.filter((item) => !same(known.get(item.id), item)).map(({ id }) => id)
  }
  return [...differing(before.nodes, after.nodes), ...differing(before.edges, after.edges)]
}
