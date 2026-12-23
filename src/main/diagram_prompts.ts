import { Kind } from '../core/diagrams/kinds'
import { Diagram } from '../core/diagrams/model'
import { slug } from '../core/model'
import type { DiagramAsk } from '../shared/diagrams'

/** The boxes and lines a request is about, as an agent finds them in the file. */
function named(d: Diagram, ids: readonly string[]): string {
  return ids.flatMap((id) => {
    const node = Diagram.node(d, id)
    if (node) return [`- node \`${id}\` ("${node.label}")`]
    const edge = Diagram.edge(d, id)
    return edge ? [`- edge \`${id}\` (${edge.source} to ${edge.target}${edge.label ? `, "${edge.label}"` : ''})`] : []
  }).join('\n')
}

/** What the user asked, with the elements it is about: the request of a one-shot answer. */
export function focused(d: Diagram, request: string, focus: readonly string[]): string {
  const list = named(d, focus)
  return list ? `${request}\n\nThe request is about these elements; change others only where it needs that:\n${list}` : request
}

const FORMAT = 'the Cosmo diagram format v1 (JSON: `version`, `kind`, `title`, `nodes` with `id`, `type`, `label`, `data`, `edges` with `id`, `source`, `target`, `type`)'
const types = (kind: Kind): string => {
  const { nodes, edges } = Kind.rules(kind)
  return `Node types: ${nodes.join(', ')}. Edge types: ${edges.join(', ')}.`
}

/** The same for an agent in a session, which writes the file itself. */
export function taskText(ask: DiagramAsk, diagram: Diagram | null): string {
  if (ask.do === 'change') {
    const kind = diagram && Diagram.kind(diagram)
    return `Change the diagram in \`${ask.key}\`.

${diagram ? focused(diagram, ask.request, ask.focus) : ask.request}

Edit that file in place, in ${FORMAT}. Keep the ids and the positions of everything that stays; leave out \`position\` for new nodes, Cosmo places them.${kind ? ` ${types(kind)}` : ''}`
  }
  const subject = ask.subject.trim() || 'the system in this folder'
  const files = ask.kinds.map((kind) => `- a \`${kind}\` diagram in \`.cosmo/diagrams/${slug(`${kind} ${ask.subject}`.trim())}.json\`. ${types(kind)}`)
  return `Draw ${subject}.

Write ${ask.kinds.length === 1 ? 'this file' : 'these files'} in ${FORMAT}:
${files.join('\n')}

Read the code first and draw what is there; never guess numbers or names, write null. Leave out \`position\`: Cosmo places the boxes.`
}
