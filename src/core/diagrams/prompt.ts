/** What an agent has to know of the format to write a diagram: what holds for every kind, and what each has beside it. */

import { BUSES, IFACES, IP_TYPES, PART_KINDS } from './hw'
import { Kind } from './kinds'
import { CATEGORIES, ROLES } from './scene/glyphs'

const list = (words: readonly string[]): string => words.join(', ')

const EVERY = `- \`id\`: a stable name (letters, digits, - or _), never renamed when you change a diagram; \`source\` and \`target\` of an edge are ids of nodes
- leave \`position\` out for new nodes, Cosmo places them; keep the positions there are exactly
- \`description\`: one short sentence. On any node: \`data.tech\` a technology whose logo is shown (PostgreSQL, Redis, Kubernetes), \`data.code\` the files that implement it (["src/orders/**"]), \`data.security\` controls and threats ("TLS 1.3", "STRIDE-T: webhook not signed")
- never guess a number, a part number, a shape or a frequency: write null, it is shown as "?"
- one concern and 4–25 nodes, in the domain language of the project`

const FRAME = 'lists the ids of its members in `data.contains`; a node is in one frame at most, frames may nest, edges join members'
const uses = 'an edge points from the one that uses to the one used, its protocol in `data.technology`'

const C4 = `- \`data.technology\` ("Node 24, Fastify"); ${uses}`

const OWN: Record<Kind, string> = {
  'high-level': `- one page for people who do not know the system: up to 15 boxes, 30 for a cloud
- a \`zone\` (layer, place, account) ${FRAME}; \`client\` has \`data.platform\` (web, mobile, desktop); ${uses}
- cloud: zones have \`data.provider\` (aws, azure, gcp, oci, huawei, alibaba, on-prem, other) and \`data.scope\` account › region (\`data.region\`) › vpc › subnet (\`data.exposure\` public, private, isolated); services have \`data.provider\`, \`data.service\` (the official product name) and \`data.category\` (${list(CATEGORIES)})
- AI systems: \`data.mlRole\` (${list(ROLES)})`,
  'c4-context': C4,
  'c4-container': C4,
  'c4-component': C4,
  microservice: `- a \`service\` for each one deployed, with \`data.technology\` and 1–3 \`data.responsibilities\`; it owns its \`database\` (\`uses\`)
- \`request\`: a synchronous call, protocol in \`data.technology\`; events: the producer \`publish\`es to a \`broker\` (topics in \`data.elements\`) or \`queue\`, the consumer \`subscribe\`s to it, the label is the name of the event
- \`client\` has \`data.platform\` (web, mobile, desktop); a \`zone\` ${FRAME}`,
  dataflow: `- processes are verb phrases with \`data.number\` ("1", "2.1"), datastores have "D1", "D2"; every flow is labelled with its data and begins or ends at a process
- a \`trust-boundary\` ${FRAME}`,
  'uml-class': `- class and interface: \`data.attributes\` [{name, type, visibility}] and \`data.methods\` [{name, params, returns, visibility}], visibility + - # or ~, \`data.stereotype\`; enum: \`data.values\`; a \`package\` ${FRAME}
- inheritance and implementation point from the child to the parent; other edges have \`data.sourceCardinality\` and \`data.targetCardinality\` ("1", "0..*")`,
  'uml-package': `- a \`package\` names its contents in \`data.elements\`, or ${FRAME}; \`data.stereotype\` ("layer", "module"); edges point from the one that depends`,
  'uml-component': `- \`data.technology\`; a \`package\` ${FRAME}; edges point from the one that depends`,
  'uml-deployment': `- \`node\`: where things run, \`artifact\`: what is deployed, both with \`data.technology\` ("AWS ECS Fargate", "OCI image")
- \`dependency\` from an artifact to its node, labelled "deploy"; \`uses\` for what talks at run time, protocol in \`data.technology\``,
  'uml-usecase': `- the \`system\` ${FRAME}, its use cases; use cases are verb phrases
- \`association\` joins an actor and a use case; \`include\` points to the included one, \`extend\` to the extended one; \`inheritance\` to the general actor`,
  'uml-sequence': `- the order of \`nodes\` is that of the lifelines, the one who begins first
- a \`message\` has \`data.order\` (1, 2, 3 …, each once) and \`data.messageType\` (sync, async, reply, create); a reply goes back to the caller; messages in a row with the same \`data.fragment\` ("alt [paid]", "else", "loop [each item]", "opt", "par") form one box`,
  'uml-activity': '- one `initial`; actions are verb phrases; decision and merge, fork and join come in pairs; the condition of a flow is in `data.guard` ("[amount > 1000]")',
  'uml-state': '- `data.entry` and `data.exit` of a state; a transition has `data.trigger` and `data.guard`',
  erd: `- \`data.columns\` [{name, type, pk, fk, nullable, unique, default}]: \`pk\`, \`nullable\` and \`unique\` true or false, \`fk\` the column it references ("users.id") or null; \`data.security\` for tables with personal or secret columns
- edges go from the referenced table to the one that references it, with \`data.sourceCardinality\` and \`data.targetCardinality\` ("1", "0..*")`,
  'nn-architecture': `- \`layer\`: \`data.layer\` its type as the framework names it ("Conv2d"), \`data.params\` {out_channels: 64}, \`data.outShape\` "[B, 64, 56, 56]", \`data.paramCount\`; from an Input layer to the output, in the order of the calls
- \`block\`: layers stacked \`data.repeat\` times; it ${FRAME}, or without \`data.contains\` it is drawn as one box
- \`forward\` is the main path, \`skip\` ends at the Add or Concat that joins it, \`attention\` feeds keys and values
- beside \`nodes\`: \`model\` {tech, task, inputShape, outputShape, totalParams, trainableParams, flops, source: code, summary or design}
- read the code, never run it`,
  'hw-schematic': `- \`part\`: \`data.part\` (${list(PART_KINDS)}), \`data.partNumber\`, \`data.package\`, \`data.voltage\`, \`data.pins\` [{name, number, dir, net}] with dir in, out, io, power, gnd or analog; one pin for a whole bus ("I2C1"); no resistors and capacitors
- \`net\`: \`data.net\` ("+3V3"), \`data.bus\` (${list(BUSES)}), \`data.address\` ("0x76"), \`data.voltage\`, \`data.sourcePin\` and \`data.targetPin\` (names of pins); from the source of power to the load, from the controller to the part; ground is a pin, never an edge
- a \`zone\` with \`data.scope\` board, power-domain, shield or subsystem ${FRAME}; a rail may end at a power-domain
- read the files as text, never run the tools`,
  'fpga-block': `- \`ip\`: \`data.ipType\` (${list(IP_TYPES)}), \`data.vendorIp\`, \`data.params\`, \`data.clockDomain\`, \`data.ports\` [{name, dir, width, iface, clock, reset}] with dir in, out or inout, out for a master; one port for a whole interface, iface one of ${list(IFACES)}
- \`signal\`: \`data.iface\`, \`data.width\`, \`data.address\`; \`clock\`: \`data.clockDomain\`, \`data.frequency\` "100 MHz"; \`data.sourcePin\` and \`data.targetPin\` are names of ports
- a \`zone\` with \`data.scope\` clock-domain (\`data.clockDomain\`, \`data.frequency\`) or subsystem ${FRAME}
- a signal between two clock domains names its synchroniser in \`data.cdc\` ("async FIFO", "2FF"); without one it is drawn red
- read the files as text, never run the tools`,
  'ux-flow': `- \`screen\`: \`data.platform\` (web, mobile or desktop, the one the project is made for: never assume it), \`data.route\`, \`data.elements\`; \`navigate\` points to the screen the user reaches, with \`data.trigger\` ("Tap Pay")`,
  freeform: `- plain shapes and arrows with labels; a \`zone\` ${FRAME}`
}

/** What a diagram of this kind may hold, a line for each rule. */
export function formatRules(kind: Kind): string {
  const { nodes, edges } = Kind.rules(kind)
  return `- types of nodes: ${list(nodes)}\n- types of edges: ${list(edges)}\n${OWN[kind]}\n${EVERY}`
}
