import type { Store } from '../store'
import { files, type Key, read } from './files'
import { Diagram, type Edge, type Node } from './model'

/** Characters: of one diagram, about 1,500 tokens. */
const MOST = 6000
/** Diagrams read for one text that names them. */
const MOST_NAMED = 2

/** What only the drawing needs. */
const DRAWN = new Set(['size', 'icon', 'contains'])

const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && value.length === 0)

/** `id uuid pk`, `total: Money`: the parts of a list in few signs. */
function short(value: unknown): string {
  if (Array.isArray(value)) return value.map(short).join('; ')
  if (typeof value !== 'object' || value === null) return String(value)
  return Object.entries(value).filter(([, v]) => !isEmpty(v)).map(([name, v]) => (name === 'name' || name === 'type' ? short(v) : v === true ? name : `${name}=${short(v)}`)).join(' ')
}

const facts = (data: object): string => Object.entries(data).filter(([name, value]) => !DRAWN.has(name) && !isEmpty(value)).map(([name, value]) => `${name}: ${short(value)}`).join(' | ')

function told(node: Node): string {
  const { id, label, type, description, data } = node
  return [`- ${id}${label && label !== id ? ` "${label}"` : ''} [${type}]${description ? ` ${description}` : ''}`, facts(data), data.contains?.length ? `holds ${data.contains.join(', ')}` : ''].filter(Boolean).join('\n    ')
}

const line = ({ id, source, target, type, label, data }: Edge): string => [`- ${id}: ${source} -> ${target} [${type}]${label ? ` "${label}"` : ''}`, facts(data)].filter(Boolean).join(' ')

/** A diagram as an agent needs it: every fact and no place, a third of its file. `focus`: only these nodes, with what they are joined to. */
export function reading(key: Key, diagram: Diagram, focus: readonly string[] = []): string {
  const asked = new Set(focus.filter((id) => Diagram.node(diagram, id)))
  for (const id of asked) for (const inside of Diagram.node(diagram, id)!.data.contains ?? []) asked.add(inside)
  const isAsked = (id: string): boolean => asked.size === 0 || asked.has(id)
  const edges = diagram.edges.filter(({ source, target }) => isAsked(source) || isAsked(target))
  const beside = new Set(asked.size === 0 ? [] : edges.flatMap(({ source, target }) => [source, target]).filter((id) => !asked.has(id)))
  const out = [
    `${diagram.title} (${key}, ${diagram.kind})${diagram.description ? `: ${diagram.description}` : ''}`,
    ...diagram.nodes.filter(({ id }) => isAsked(id)).map(told), ...(edges.length > 0 ? ['Lines:', ...edges.map(line)] : []),
    ...(beside.size > 0 ? [`Beside it: ${diagram.nodes.filter(({ id }) => beside.has(id)).map(({ id, label, type }) => `${id} "${label}" [${type}]`).join(', ')}`] : [])
  ].join('\n')
  return out.length <= MOST ? out : `${out.slice(0, out.lastIndexOf('\n', MOST))}\n… the rest is in the file`
}

/** The diagrams a text names by their file, each with the boxes it names as `` `id` ``. */
export async function readingsIn(store: Store, text: string): Promise<string[]> {
  if (!text.includes('.json')) return []
  const named = (await files(store)).filter(([key]) => text.includes(key)).slice(0, MOST_NAMED)
  const all = await Promise.all(named.map(async ([key, file]) => {
    const diagram = await read(file).catch(() => null)
    return diagram && reading(key, diagram, diagram.nodes.map(({ id }) => id).filter((id) => text.includes(`\`${id}\``)))
  }))
  return all.filter((one) => one !== null)
}
