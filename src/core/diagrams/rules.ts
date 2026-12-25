/** What a diagram of a kind may hold: what is wrong with a file, and an agent's reply forced into the rules. */

import { nameEdges } from './ids'
import { Kind } from './kinds'
import { Diagram } from './model'
import { symbolOf } from './shapes'

/** Something a file does against the rules of its kind. */
export interface Fault {
  code: 'kind' | 'node_type' | 'edge_type' | 'missing_end' | 'no_process'
  /** The node or edge; empty when it is about the whole diagram. */
  id: string
  /** The kind or type that is not known. */
  name: string
}

/** What is wrong with a file, which stays usable in the editor. */
export function faults(d: Diagram): Fault[] {
  const { nodes, edges } = Kind.rules(Diagram.kind(d))
  const types = new Map(d.nodes.map((n) => [n.id, n.type]))
  const out: Fault[] = []
  if (!Kind.fromId(d.kind)) out.push({ code: 'kind', id: '', name: d.kind })
  for (const n of d.nodes) if (!nodes.includes(n.type)) out.push({ code: 'node_type', id: n.id, name: n.type })
  for (const e of d.edges) {
    if (!types.has(e.source) || !types.has(e.target)) out.push({ code: 'missing_end', id: e.id, name: '' })
    else if (!edges.includes(e.type)) out.push({ code: 'edge_type', id: e.id, name: e.type })
    else if (d.kind === 'dataflow' && ![e.source, e.target].some((id) => types.get(id) === 'process')) out.push({ code: 'no_process', id: e.id, name: '' })
  }
  return out
}

const SENTENCES: Record<Fault['code'], (fault: Fault) => string> = {
  kind: ({ name }) => `unknown kind "${name}"`,
  node_type: ({ id, name }) => `${id}: node type "${name}" is not part of this kind`,
  edge_type: ({ id, name }) => `${id}: edge type "${name}" is not part of this kind`,
  missing_end: ({ id }) => `${id}: an end is missing`,
  no_process: ({ id }) => `${id}: a data flow must start or end at a process`,
}

/** The same in words, for agents and the command line. */
export const problems = (d: Diagram): string[] => faults(d).map((fault) => SENTENCES[fault.code](fault))

/** Drawn without words. */
const UNLABELLED = new Set(['initial', 'final', 'fork', 'join', 'merge', 'atom', 'image', 'panel', 'blank-panel'])
/** May it stay without a name? */
export const isNameless = (type: string): boolean => UNLABELLED.has(type) || symbolOf(type) !== null

/** Known types, unique ids, labels, edges only between boxes that exist. */
export function normalize(d: Diagram): void {
  const kind = Diagram.kind(d)
  const rules = Kind.rules(kind)
  d.kind = kind
  const written = new Set(d.nodes.map((n) => n.id))
  const ids = new Set<string>()
  d.nodes.forEach((n, i) => {
    if (!n.id.trim() || ids.has(n.id)) {
      // `n<i>`, or the next one no box is called
      let k = i + 1
      while (written.has(`n${k}`) || ids.has(`n${k}`)) k++
      n.id = `n${k}`
    }
    ids.add(n.id)
    if (!rules.nodes.includes(n.type)) n.type = rules.nodes[0]!
    if (!n.label.trim() && !isNameless(n.type)) n.label = n.id
  })
  for (const n of d.nodes) if (n.data.contains) n.data.contains = n.data.contains.filter((id) => ids.has(id) && id !== n.id)
  d.edges = d.edges.filter((e) => ids.has(e.source) && ids.has(e.target))
  for (const e of d.edges) if (!rules.edges.includes(e.type)) e.type = rules.edges[0]!
  nameEdges(d)
}
