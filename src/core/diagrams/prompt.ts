/** What an agent has to know of the format to write a diagram: what holds for every kind, and what each has beside it. */

import { BUSES, IFACES, IP_TYPES, PART_KINDS } from './hw'
import { Kind } from './kinds'
import { CATEGORIES, ROLES } from './scene/glyphs'
import { EVENTS, GATEWAYS, TASKS } from './scene/shapes'
import { symbolOf } from './shapes'

const list = (words: readonly string[]): string => words.join(', ')

const EVERY = `- \`id\`: a stable name (letters, digits, - or _), never renamed when you change a diagram; \`source\` and \`target\` of an edge are ids of nodes
- leave \`position\` out for new nodes, Cosmo places them; keep the positions there are exactly
- \`description\`: one short sentence. On any node: \`data.tech\` a technology whose logo is shown (PostgreSQL, Redis, Kubernetes), \`data.code\` the files that implement it (["src/orders/**"]), \`data.security\` controls and threats ("TLS 1.3", "STRIDE-T: webhook not signed")
- never guess a number, a part number, a shape or a frequency: write null, it is shown as "?"
- one concern and 4–25 nodes, in the domain language of the project`

const FRAME = 'lists the ids of its members in `data.contains`; a node is in one frame at most, frames may nest, edges join members'
const uses = 'an edge points from the one that uses to the one used, its protocol in `data.technology`'

const C4 = `- \`data.technology\` ("Node 24, Fastify"); ${uses}`

const FIELDS = `\`data.fields\` of a \`packet\`: a line for each field, type, name, byte order (little, big or -), what it is ("uint32 no little \\"number of the message\\"", "uint8[16] data -"); Cosmo counts offsets and sizes`

/** What a cloud of one maker holds. */
const cloud = (maker: string, provider: string | null, products: string): string => `- a \`service\` for each product of ${maker} that is used, \`data.service\` its official name (${products})${provider ? `, \`data.provider\` ${provider}` : ''}, \`data.category\` (${list(CATEGORIES)})
- a \`zone\` (account, region, network, subnet, site) ${FRAME}${provider ? '; `data.scope` account › region (`data.region`) › vpc › subnet (`data.exposure` public, private, isolated)' : ''}
- \`client\` has \`data.platform\`; ${uses}`

/** The parts of a board, whose frames hold what is written in them. */
const board = (frames: string, cards = '`entry`: a short sentence, more of it in `description`'): string => `- ${frames}; each ${FRAME}, from the top down
- ${cards}
- no edges, but where two cards really belong together`

const flow = 'the condition of an edge out of a decision is its label ("yes", "no")'
const pins = (kind: Kind): string => Kind.rules(kind).nodes.flatMap((type) => { const names = Object.keys(symbolOf(type)?.pins ?? {}); return names.length ? [`${type} ${names.join(' ')}`] : [] }).join('; ')
const PLACED = 'every node has `position` {x, y} from the top left and `data.size` {w, h}: here you place everything, nothing is moved for you'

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
  freeform: `- plain shapes and arrows with labels; a \`zone\` ${FRAME}`,

  'dependency-graph': `- \`module\`: a package, folder or file of the project, \`library\`: one from outside, its version in \`data.technology\`; read the manifests and the imports, guess none
- an edge points from the one that needs to the one it needs; a \`package\` ${FRAME}`,
  gitflow: `- a \`branch\` for each branch, in the order of their rows (main first), joined to its first commit; \`commit\` and \`release\` ("v1.2.0") have \`data.branch\`, the name of theirs
- \`follows\` leads from a commit to the next one, also where a branch begins; \`merges\` from the last commit of a branch to the one that takes it in`,
  'threat-model': `- processes, datastores and flows as in a data flow diagram; a \`trust-boundary\` ${FRAME}
- a \`threat\` names what can happen, \`data.number\` its STRIDE letter with a number ("T1"), and \`threatens\` what it is about; a \`mitigation\` \`mitigates\` it, with \`data.code\` where it exists; say in \`description\` when there is none`,
  aws: cloud('AWS', 'aws', '"AWS Lambda", "Amazon RDS"'),
  'aws-3d': `- blocks seen from above: \`iso-service\`, \`iso-server\`, \`iso-database\`, \`iso-storage\`, \`iso-user\`, with \`data.service\` the official name ("Amazon S3") and \`data.provider\` aws; at most 15
- a \`zone\` ${FRAME}; ${uses}`,
  azure: cloud('Azure', 'azure', '"Azure Functions", "Azure SQL Database"'),
  gcp: cloud('Google Cloud', 'gcp', '"Cloud Run", "BigQuery"'),
  'ibm-cloud': cloud('IBM Cloud', null, '"Code Engine", "Db2 on Cloud"'),
  sap: cloud('SAP', null, '"SAP S/4HANA", "SAP BTP Integration Suite"'),
  salesforce: cloud('Salesforce', null, '"Sales Cloud", "Marketing Cloud", "MuleSoft"'),
  citrix: cloud('Citrix', null, '"Citrix Gateway", "StoreFront", "Delivery Controller"'),
  veeam: cloud('Veeam', null, '"Backup & Replication", "Backup Proxy", "Scale-out Repository"'),
  iot: `- \`device\`, \`sensor\` and \`actuator\` with \`data.technology\` ("ESP32", "DHT22"); topics of the \`broker\` in \`data.elements\`; \`publish\` and \`subscribe\` are labelled with the topic, the protocol in \`data.technology\`
- ${FIELDS}
- a \`zone\` ${FRAME}`,
  network: `- \`data.technology\` the model or address ("10.0.1.1/24"); a \`zone\` (site, VLAN, DMZ) ${FRAME}; edges are labelled with the port, VLAN or speed
- ${FIELDS}`,
  homelab: `- \`data.technology\` the model, system or address; a \`service\` or \`container\` stands in the \`zone\` of its host, which ${FRAME}; \`link\` is a cable, \`uses\` one service calling another`,
  rack: `- a \`rack\` with \`data.units\` its height (42) ${FRAME}; each device in it has \`data.units\` how many it takes and \`data.slot\` the lowest one it is in, counted from the ground; without \`slot\` they stand from the top in the order of \`data.contains\`
- \`data.technology\` the model; \`cable\` only for the links that matter`,
  protocol: `- \`endpoint\` (or server, client, device) with \`data.technology\` "192.168.1.20:5005"; a \`packet\` for each message between them: one edge from the sender to the packet, one from the packet to the receiver, of the type of the protocol
- ${FIELDS}; \`data.number\` the id of the message ("0x01")
- the same messages may stand in \`contracts/<name>.packets.yaml\`: keep them alike`,

  'uml-composite': `- a \`structure\` is the class seen from inside and ${FRAME}: its parts, each a \`role\` labelled "name : Type [1..*]", and its \`port\`s; \`joins\` is a connector, \`delegates\` leads from a port to the part that does the work`,
  'uml-profile': `- a \`stereotype\` has its tags in \`data.elements\` ("timeout : Integer"); \`extension\` points from it to the \`metaclass\` it extends ("Class", "Component"); a \`package\` ${FRAME}`,
  sysml: `- \`sysml-block\`: values and parts in \`data.elements\` ("mass : kg"); \`requirement\`: \`data.number\` "R1.2" and its text in \`description\`; \`constraint\`: its formula in \`data.elements\`
- \`composition\` begins at the whole, multiplicities in \`data.sourceCardinality\` and \`data.targetCardinality\`; \`satisfy\`, \`verify\`, \`derive\` and \`refine\` point to the requirement`,
  'uml-communication': '- an `object` is labelled "name : Class"; a `call` has `data.order` (1, 2, 3 …) and is labelled with its message ("pay(amount)"); a `reply` likewise',
  'uml-timing': `- a \`lifeline\` has its states from the top down in \`data.values\` and its changes in \`data.points\`, a time and the state from then on ("0 Idle", "12.5 Busy"); all in one unit, named in the title
- a \`stimulus\` is a message between two lifelines at the time \`data.value\``,
  sankey: '- an `amount` leads from a `stage` to the next and has `data.value`, how much flows, all in one unit; what comes in goes out, a loss is a stage too; the unit in `data.value` of a stage; no circles',

  flowchart: `- one \`start\`; steps are verb phrases; ${flow}; \`connector\` is a circle with a letter where the flow goes on elsewhere`,
  workflow: `- steps are verb phrases, who does one in \`data.technology\`; ${flow}; a \`zone\` (phase, department) ${FRAME}; \`notifies\` only informs`,
  swimlane: `- a \`lane\` for each one who does something, in the order of the first step, ${FRAME}; every step is in a lane; ${flow}`,
  bpmn: `- a \`lane\` for each participant ${FRAME}; tasks are verb phrases, \`data.marker\` one of ${list(TASKS)}
- events have \`data.marker\` when they are more than plain (${list(EVENTS)}); a \`gateway\` has \`data.marker\` ${list(GATEWAYS)}, and one that splits is joined by one of the same kind; the condition is the label of the edge
- \`sequence-flow\` stays inside a participant, \`message-flow\` goes between two, \`association\` leads to data`,
  'bpmn-choreography': `- a \`choreography-task\` is one exchange, \`data.elements\` its two parties, the one who begins first; events and gateways as in BPMN: \`data.marker\` ${list(GATEWAYS)}`,
  epc: '- events ("order received") and functions ("check stock") take turns; a `connector` is labelled "and", "or" or "xor" and joins again what it split; `organisation` and `information` are joined to their function by `association`',
  'circular-flow': '- 3 to 8 steps in the order they come round, the last one leads to the first',
  'requirements-flow': `- \`requirement\`: \`data.number\` "R1.2", its text in \`description\`; \`satisfy\` leads from what fulfils it, \`verify\` from its \`test-case\`, \`derive\` from the one that comes from it; \`data.code\` where it is built; ${flow}`,
  'value-stream': `- from \`supplier\` to \`customer\`; a \`production-step\` has its times in \`data.elements\` ("C/T 45 s", "C/O 10 min", "uptime 85 %"), an \`inventory\` between two steps its amount in \`data.value\`; \`push\` and \`pull\` move goods, \`information\` orders and plans`,
  'process-engineering': `- a tag for each device ("P-101"), its size in \`data.value\`; an \`instrument\` is labelled as in ISA 5.1 ("PT-101", "FIC-102") and joined by \`instrument-line\`; \`pipe\` is labelled with what flows in it; a \`zone\` ${FRAME}`,
  'risk-tree': '- the unwanted event at the top; below it its causes, joined through a `connector` "and" or "or", down to those with a probability in `data.value` ("0.02"), or its outcomes with theirs; `branch` leads downwards',

  'hw-block': `- \`data.technology\` the part ("STM32H743", "TJA1051") and \`data.value\` what counts ("480 MHz"); edges are labelled with the interface ("SPI 20 MHz", "24 V"); \`power\` from the source to the load
- a \`zone\` (board, module) ${FRAME}
- ${FIELDS}: beside the link it is sent on`,
  'hw-architecture': `- from the cores down: \`core\`, \`cache\`, \`interconnect\`, then memory and peripherals; sizes in \`data.technology\` ("32 KB, 8-way"), addresses in \`description\`; a \`bus\` is labelled with its protocol and width ("AXI4 128 bit")
- a \`zone\` (cluster, clock or power domain) ${FRAME}`,
  logic: `- inputs at the left, outputs at the right, each signal once; gates may stay without a label; more than one bit: a \`bus\` with \`data.width\`
- \`data.sourcePin\` and \`data.targetPin\` name a terminal: ${pins('logic')}
- it does what the truth table or the HDL says: check each output before you save`,
  rtl: `- registers and the logic between them, as after synthesis: \`register\` ("state_q"), \`mux\`, \`alu\`, \`adder\`, \`comparator\`, a \`logic-block\` for the rest, an \`fsm\` for a controller; \`data.width\` of an edge in bits
- \`data.sourcePin\` and \`data.targetPin\` name a terminal: ${pins('rtl')}
- \`clock\` to the CLK of registers, \`data.clockDomain\` its name; a \`zone\` (module) ${FRAME}`,
  pipeline: `- \`pipeline-stage\`s in their order with a \`register\` between two ("IF/ID"); \`forwarding\` leads back to where a result is needed; it works for processors and for data and build pipelines
- to show how instructions overlap: an \`instruction\` for each, \`data.stages\` what it does in each cycle (["IF", "ID", "stall", "EX"]), \`data.cycle\` the cycle of the first; no edges between them
- \`data.sourcePin\` and \`data.targetPin\`: ${pins('pipeline')}`,
  circuit: `- the name of a part in \`label\` ("R1"), its value in \`data.value\` ("10 kΩ"), null when it is not known; \`data.rotation\` 90, 180 or 270
- a \`wire\` joins two terminals, \`data.sourcePin\` and \`data.targetPin\` say which: ${pins('circuit')}; as many \`ground\`s as keep it easy to read; every circuit is closed`,

  kanban: board('a `column` for each state of the work ("To do", "Doing", "Done"), its limit in `data.value` ("3")', '`card`: tags in `data.elements`, who has it in `data.owner`'),
  'story-map': board('an `activity` for each thing the user wants to reach, in the order they come', 'in it first a `user-step`, then its `story`s, the most important first; the release in `data.elements`'),
  gantt: `- \`job\`: \`data.start\` and \`data.end\` ("2027-01-15", or numbers) or \`data.duration\` in days after what it waits for; \`data.progress\` percent done, \`data.owner\`, \`data.section\` the phase it belongs to; a \`milestone\` has only \`data.start\`
- \`after\` leads from a job to the one that waits for it; the order of \`nodes\` is that of the rows`,
  pert: '- `data.duration` of each task, all in one unit; `after` leads from a task to the one that waits for it; Cosmo works out the earliest and latest times and marks the critical path',
  timeline: '- `event` and `milestone` with `data.start` ("2027", "2027-Q2", "2027-03-15"), what happened in `description`; `period` with `data.start` and `data.end`, its row in `data.section`; without any dates they stand in the order of `nodes`',
  raci: '- a `duty` for each row, a `position` for each column; an edge from the duty to the position is its letter: `responsible`, `accountable`, `consulted`, `informed`; every duty has exactly one accountable',
  'business-model-canvas': board('nine `section`s in this order: key partners, key activities, key resources, value propositions, customer relationships, channels, customer segments, cost structure, revenue streams'),
  swot: board('four `section`s in this order: strengths, weaknesses, opportunities, threats'),
  pestel: board('a `section` for each: political, economic, social, technological, environmental, legal'),
  'five-c': board('five `section`s: company, collaborators, customers, competitors, context'),
  't-chart': board('two `section`s: the sides that are compared'),

  'mind-map': '- one `topic`, the subject; an `idea` is a word or two; `branch` leads outwards, three levels at most; the main branches in the order of `edges`',
  'concept-map': '- concepts are nouns, each `relation` is labelled with a verb, so that the three read as a sentence ("plants" "need" "water")',
  'org-chart': '- `position`: the name in `label`, what they do in `data.technology`; `team` for a group, `vacancy` for an open place; `branch` leads from the one above to the one below, `assists` to a staff position',
  tree: '- one `topic` at the top; `branch` leads downwards; those below each other in the order of `edges`',
  'sentence-tree': '- `phrase`: the category ("S", "NP", "V"), `word`: a word of the sentence, in its order; `branch` leads downwards',
  fishbone: '- one `effect`, the problem; 4 to 8 `cause-group`s lead to it ("People", "Method", "Machine", "Material"); a `cause` leads to its group or to the cause it explains',

  chart: `- a node for each series: \`bars\`, \`line\` or \`area\` with \`data.points\` ["Jan 12", "Feb 15.5"], at most 8, all in one unit; or a \`slice\` for each part of a whole with \`data.value\` ("42")
- only numbers from the project or the user, their source in \`description\`; no edges`,
  venn: '- 2 to 4 `set`s, what each has alone in `data.elements`; `shared`: what the sets in `data.sets` (their ids) have in common, in `label` and `data.elements`; no edges',
  infographic: `- ${PLACED}
- \`figure\`: a number in \`data.value\` ("42 %"), what it is in \`label\`; \`medallion\`: \`data.number\` or \`data.tech\` in a circle; \`heading\`, \`text\`, \`chevron\` for steps, \`ribbon\`; one thought, a page of about 900 × 1200`,

  wireframe: `- ${PLACED}; a \`browser-window\` is about 1000 × 640 (its address in \`data.route\`), a \`phone-screen\` 320 × 640; both, and a \`panel\`, list the ids of what is in them in \`data.contains\`
- \`text-field\` and \`dropdown\`: the name in \`label\`, what is in it in \`data.value\`; \`data.value\` of a \`checkbox\` or \`toggle\` that is on: "on"; \`item-list\` and \`nav-bar\`: their entries in \`data.elements\`; \`button\`: \`data.marker\` "secondary" for a quiet one; \`navigate\` leads to the next window
- a finished design is a screen instead: \`design_guide\` for "screen"`,
  floorplan: `- ${PLACED}; 50 units are one metre
- a \`room\` lists what stands in it in \`data.contains\`, its area in \`data.value\` ("12 m²"); rooms that share a wall touch; \`door\` and \`window\` lie on a wall, \`data.rotation\` 90, 180 or 270; \`wall\` only for one inside a room`,
  'structural-formula': '- an `atom` is labelled with its symbol and hydrogens ("OH", "NH2"); a carbon in the chain has an empty label; bonds are `single-bond`, `double-bond`, `triple-bond`, `wedge-bond` and `hashed-bond`, from the narrow end; count the bonds of every atom'
}

/** What a diagram of this kind may hold, a line for each rule. */
export function formatRules(kind: Kind): string {
  const { nodes, edges } = Kind.rules(kind)
  return `- types of nodes: ${list(nodes)}\n- types of edges: ${list(edges)}\n${OWN[kind]}\n${EVERY}`
}
