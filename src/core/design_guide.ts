/**
 * How an agent makes what Cosmo shows in Diagrams & Screens. It asks for this when the user wants one, so that no session pays for it
 * otherwise: `design_guide` of the MCP server, `cosmo guide`.
 */

import * as diagrams from './diagrams'
import { Group, Kind } from './diagrams/kinds'
import { formatRules } from './diagrams/prompt'
import { table } from './i18n'
import * as screens from './screens'
import type { Store } from './store'

export const GUIDES = ['diagram', 'screen', 'contract'] as const
export type Guide = (typeof GUIDES)[number]

export async function designGuide(store: Store, what: Guide, kind: string | null): Promise<string> {
  if (what === 'screen') return screens.guide(store)
  if (what === 'contract') return CONTRACT
  return (kind === null ? kinds() : diagram(kind)) + (await known(store))
}

/** Most diagrams named. */
const NAMED = 40

async function known(store: Store): Promise<string> {
  const all = await diagrams.list(store)
  if (all.length === 0) return ''
  return `\n\nThe diagrams there are, by their key, which is also their file. To change one, \`diagram_save\` with its key and only what changes:\n${all.slice(0, NAMED).map(([key, { title, kind }]) => `- \`${key}\` — ${title} (${kind})`).join('\n')}`
}

/** For an agent the names are in English, whatever the user reads. */
const nameOf = (kind: Kind): string => table('core', 'en')[Kind.key(kind)] ?? kind

/** By group and without their names: nearly all say what they are, and the list goes into the context of the agent. */
const kinds = (): string => `Kinds of diagram:\n${Group.all().map((group) => `- ${group.replace('_', ' ')}: ${Kind.all().filter((kind) => Kind.group(kind) === group).join(', ')}`).join('\n')}\n\nAsk again with \`kind\` for how one is written.`

function diagram(id: string): string {
  const kind = Kind.fromId(id)
  if (!kind) throw new Error(`no kind of diagram \`${id}\`. ${kinds()}`)
  const { nodes, edges } = Kind.rules(kind)
  const shape = {
    version: 1, kind, title: '...',
    nodes: [{ id: 'OrderService', type: nodes[0], label: '...', description: '...', data: {} }],
    edges: [{ id: 'e1', source: 'OrderService', target: '...', type: edges[0], label: '...' }]
  }
  return `A ${nameOf(kind)} diagram is one JSON object:
${JSON.stringify(shape)}

${formatRules(kind)}

Read the code first and draw what is there. Save it with the tool \`diagram_save\`, which also says what is wrong with it.`
}

const CONTRACT = `An API contract is a file in \`contracts/\` of the project: \`<name>.openapi.yaml\` (OpenAPI 3.1) for HTTP, \`<name>.asyncapi.yaml\` (AsyncAPI 3) for events and WebSockets, \`<name>.packets.yaml\` for messages in bytes (TCP, UDP, serial, CAN).

- HTTP and events: one operation for each thing a client can do, with \`operationId\`, \`summary\`, parameters, request, every answer it really gives (errors too) and schemas in \`components\`.
- Where the code exists, write what it does and not what it should do; \`x-cosmo-code: ["src/orders.ts:42"]\` on an operation leads there.
- \`x-cosmo-diagram: [".cosmo/diagrams/orders.json"]\` on an operation leads to a diagram of it.
- Packets are written like this, a field in a line: type, name, byte order (\`-\` for a single byte), what it is. \`uint8[16]\` is an array, \`uint8[length]\` one as long as the field \`length\` says, \`uint8:3\` three bits; Cosmo counts offsets and sizes itself.
\`\`\`yaml
packets: 1.0
info: { title: Motor control, version: 1.0.0 }
endian: little
endpoints:
  control: { protocol: udp, address: 192.168.1.20, port: 5005 }
types:
  Header: |
    uint32 no little "number of the message"
messages:
  SetSpeed:
    id: 0x01
    endpoint: control
    from: panel
    to: motor
    summary: Sets the speed
    fields: |
      Header header -
      int8 control - "what to do"
\`\`\`
- Cosmo shows the file as soon as it is in the project's own folder; one written in a worktree when its branch is merged.`
