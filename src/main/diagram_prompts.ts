import { Diagram } from '../core/diagrams/model'
import { reading } from '../core/diagrams/reading'

/** The boxes and lines a request is about, as an agent finds them in the file. */
function named(d: Diagram, ids: readonly string[]): string {
  return ids.flatMap((id) => {
    const node = Diagram.node(d, id)
    if (node) return [`- node \`${id}\` ("${node.label}")`]
    const edge = Diagram.edge(d, id)
    return edge ? [`- edge \`${id}\` (${edge.source} to ${edge.target}${edge.label ? `, "${edge.label}"` : ''})`] : []
  }).join('\n')
}

/** What an agent is asked, to change a diagram. `focus`: ids of what the request is about; empty: the whole diagram. */
export function changeText(key: string, d: Diagram, request: string, focus: readonly string[]): string {
  const list = named(d, focus)
  return `Change the diagram "${d.title}" (\`${key}\`): ${request}
${list && `\nThis is about these elements; change others only where it needs that:\n${list}\n`}
This is what it shows now; you need not read the file:
${reading(key, d)}

Save the change with the tool \`diagram_save\`: this key, and only what is new or different.`
}
