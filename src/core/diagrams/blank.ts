import { Kind } from './kinds'
import { Diagram, type Node } from './model'
import { seedData } from './size'

/** A start for a new diagram: two connected boxes of the kind. */
export function blank(kind: Kind, title: string): Diagram {
  const { nodes, edges } = Kind.rules(kind)
  const box = (id: string, label: string): Node => {
    const n: Node = { id, type: nodes[0]!, label, data: {} }
    seedData(n)
    return n
  }
  const d: Diagram = { ...Diagram.default(), kind, title, nodes: [box('a', 'A'), box('b', 'B')] }
  const first = { id: 'a-b', source: 'a', target: 'b', type: edges[0]! }
  d.edges.push(kind === 'uml-sequence' ? { ...first, label: 'request()', data: { order: 1 } } : { ...first, data: {} })
  return d
}

/** A free canvas with nothing on it yet. */
export const emptyCanvas = (title: string): Diagram => ({ ...Diagram.default(), kind: 'freeform', title })
