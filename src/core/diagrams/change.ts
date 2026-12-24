import { Diagram } from './model'

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const listOf = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : [])

/** What there is, with the fields that are named in place of the old ones; `data` field by field. */
const over = (old: Json, next: Json): Json => ({ ...old, ...next, ...(isObject(next.data) && { data: { ...(isObject(old.data) ? old.data : {}), ...next.data } }) })

/** `next` over the list: known ids are changed, new ones come after. When `next` names all of them, the order is its order. */
function merged(old: Json[], next: Json[], idOf: (item: Json) => unknown): Json[] {
  const changes = new Map<unknown, Json>(next.map((item) => [idOf(item) ?? item, item]))
  const known = new Set<unknown>(old.map(({ id }) => id))
  const [kept, added] = [old.map((item) => (changes.has(item.id) ? over(item, { ...changes.get(item.id)!, id: item.id }) : item)), next.filter((item) => !known.has(idOf(item)))]
  if (!old.every(({ id }) => changes.has(id))) return [...kept, ...added]
  const all = new Map<unknown, Json>(kept.map((item) => [item.id, item]))
  return next.map((item) => all.get(idOf(item)) ?? item)
}

/**
 * A diagram with a part of it changed: `part` has the shape of a diagram and holds only what is different, nodes and edges by their ids.
 * What it does not name stays as it is, its place too. `gone`: ids to take out.
 */
export function changed(diagram: Diagram, part: unknown, gone: readonly string[] = []): Diagram {
  const [now, next] = [Diagram.toJson(diagram), isObject(part) ? part : {}]
  const out = new Set(gone)
  const stays = ({ id }: Json): boolean => !out.has(id as string)
  const nodes = merged(listOf(now.nodes).filter(stays), listOf(next.nodes), ({ id }) => id)
  const lines = listOf(now.edges).filter((edge) => stays(edge) && stays({ id: edge.source }) && stays({ id: edge.target }))
  // A line without an id is the one between the same two, when there is just one.
  const between = (edge: Json): unknown => {
    if (edge.id !== undefined) return edge.id
    const same = lines.filter(({ source, target }) => source === edge.source && target === edge.target)
    return same.length === 1 ? same[0]!.id : undefined
  }
  for (const node of nodes) if (isObject(node.data) && Array.isArray(node.data.contains)) node.data = { ...node.data, contains: node.data.contains.filter((id) => !out.has(id as string)) }
  const { nodes: _nodes, edges: _edges, ...rest } = next
  return Diagram.from({ ...now, ...rest, nodes, edges: merged(lines, listOf(next.edges), between) })
}
