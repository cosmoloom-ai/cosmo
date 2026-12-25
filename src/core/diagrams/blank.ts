import { Kind } from './kinds'
import { Diagram, type Node } from './model'
import { seedData } from './size'
import { type Start, STARTS } from './starts'

const DAY = 86_400_000
/** The day `+7` stands for. */
const dayOf = (day: string | null | undefined): string | null => (day?.startsWith('+') ? new Date(Date.now() + Number(day) * DAY).toISOString().slice(0, 10) : null)

/** A start for a new diagram: what its kind begins with, or two joined boxes. `say` reads the language files. */
export function blank(kind: Kind, title: string, say: (key: string) => string): Diagram {
  const { nodes, edges } = Kind.rules(kind)
  const first = nodes[0]!
  const start: Start = STARTS[kind] ?? { nodes: [['a', first, 'A'], ['b', first, 'B']], edges: [kind === 'uml-sequence' ? ['a', 'b', undefined, 'request()', { order: 1 }] : ['a', 'b']] }
  const seen = new Map<string, number>()
  const wordsOf = (label: string, type: string): string => {
    if (label.startsWith('@')) return say(`dstart.${label.slice(1)}`)
    if (label !== '#') return label
    const nth = (seen.get(type) ?? 0) + 1
    seen.set(type, nth)
    return start.nodes.filter(([, other, words = '#']) => other === type && words === '#').length > 1 ? `${say(`dnode.${type}`)} ${nth}` : say(`dnode.${type}`)
  }
  return {
    ...Diagram.default(),
    kind,
    title,
    nodes: start.nodes.map(([id, type, label = '#', { at, ...data } = {}]) => {
      const n: Node = { id, type, label: wordsOf(label, type), data: {}, ...(at && { position: { x: at[0], y: at[1] } }) }
      seedData(n)
      Object.assign(n.data, structuredClone(data))
      for (const end of ['start', 'end'] as const) n.data[end] = dayOf(n.data[end]) ?? n.data[end]
      return JSON.parse(JSON.stringify(n)) as Node
    }),
    edges: (start.edges ?? []).map(([source, target, type = edges[0]!, label, data = {}]) => ({ id: `${source}-${target}`, source, target, type, ...(label && { label: wordsOf(label, type) }), data: { ...data } })),
  }
}

/** A free canvas with nothing on it yet. */
export const emptyCanvas = (title: string): Diagram => ({ ...Diagram.default(), kind: 'freeform', title })
