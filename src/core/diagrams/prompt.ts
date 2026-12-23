/** Asking an agent to draw a diagram, and reading its answer. */

import { t } from '../i18n'
import { Kind } from './kinds'
import { Diagram } from './model'
import { normalize } from './rules'

const RULES = `- ids are stable names (letters, digits, - or _), never renamed when revising
- omit \`position\` for new nodes; keep existing positions exactly
- data by type: class/interface \`attributes\` [{name,type,visibility}] and \`methods\` [{name,params,returns,visibility}]; enum \`values\`; \
entity \`columns\` [{name,type,pk,fk,nullable}] (\`pk\` / \`nullable\` true or false, \`fk\` the referenced "table.column" or null); \
containers and services \`technology\`; frames (zone, trust-boundary, package, block, a use case \`system\`) list members in \`contains\`; \
optional \`tech\` names a technology logo (e.g. PostgreSQL, Redis, Kubernetes, PyTorch); cloud nodes \`provider\` + \`service\`; \
\`screen\` nodes \`platform\` (web, mobile or desktop), \`route\` and \`elements\`; \`client\` nodes \`platform\`
- the platform is the target platform of the project context: never assume mobile or web on your own
- edges: \`data.sourceCardinality\` / \`targetCardinality\` for class and ER relations; \
sequence messages \`data.order\` (1..n) and \`data.messageType\` (sync, async, reply, create), \`data.fragment\` ("alt [ok]", "else", "loop [each]"); \
hardware nets \`data.net\`, \`data.bus\`, \`data.sourcePin\` / \`targetPin\`; FPGA \`data.iface\`, \`data.width\`, \`data.clockDomain\`, \`data.cdc\`
- never guess numbers, part numbers, shapes or frequencies: write null
- use the domain language of the project; 4–25 nodes`

/** The prompt that asks for a new diagram, or for changes to `existing`. */
export function prompt(kind: Kind, request: string, context: string, existing: Diagram | null): string {
  const { nodes, edges } = Kind.rules(kind)
  const task = existing
    ? `Revise this diagram as requested. Keep ids, positions and everything the request does not affect.\n\nRequest: ${request}\n\nCurrent diagram:\n${Diagram.toText(existing)}`
    : `Draw a ${t(Kind.key(kind))} diagram (kind ${kind}). Subject: ${request.trim() || 'the whole system'}\n`
  const shape = {
    version: 1,
    kind,
    title: '...',
    nodes: [{ id: 'OrderService', type: '...', label: '...', description: '...', data: {} }],
    edges: [{ id: 'e1', source: 'OrderService', target: '...', type: '...', label: '...' }],
  }
  return `${task}
Return ONLY one JSON object in the Cosmo diagram format v1, no prose, no code fences:
${JSON.stringify(shape)}

Rules:
- node types: ${nodes.join(', ')}
- edge types: ${edges.join(', ')}
${RULES}

## Project context
${context}
`
}

/** An agent's answer as a diagram of `kind` that follows its rules. Throws when there is none in it. */
export function parseReply(reply: string, kind: Kind): Diagram {
  const d = Diagram.from(findDiagram(reply))
  d.kind = kind
  normalize(d)
  if (!d.nodes.length && kind !== 'uml-sequence') throw new Error('the diagram has no nodes')
  return d
}

/** How often to look further after braces that hold no diagram. */
const MAX_TRIES = 50

/** The JSON object in an answer that may have words, with braces of their own, around it. */
function findDiagram(reply: string): unknown {
  /** The largest thing in braces that is no diagram: what the answer meant to be. */
  let best = { length: 0, value: null as unknown, error: '' }
  let start = reply.indexOf('{')
  if (start < 0) throw new Error('no JSON object in the reply')
  for (let tries = 0; start >= 0 && tries < MAX_TRIES; tries++) {
    const end = endOfObject(reply, start)
    const length = (end ?? reply.length) - start
    let value: unknown = null
    let error = ''
    try {
      value = JSON.parse(reply.slice(start, start + length))
      if (Array.isArray((value as { nodes?: unknown }).nodes)) return value
    } catch (e) {
      error = (e as Error).message
    }
    if (length > best.length) best = { length, value, error }
    start = reply.indexOf('{', end ?? start + 1)
  }
  if (best.error) throw new Error(`the reply is not valid JSON: ${best.error}`)
  return best.value
}

/** The end of the object that opens at `start`; null when it never closes. */
function endOfObject(text: string, start: number): number | null {
  const mark = /"(?:[^"\\]|\\[\s\S])*"|[{}]/g
  mark.lastIndex = start
  let depth = 0
  for (let m = mark.exec(text); m; m = mark.exec(text)) {
    if (m[0] === '{') depth++
    else if (m[0] === '}' && --depth === 0) return mark.lastIndex
  }
  return null
}
