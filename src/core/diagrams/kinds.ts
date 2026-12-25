/** The kinds of diagrams: the notation each one allows, and how it is laid out. */

export type Group = 'architecture' | 'cloud' | 'uml_structure' | 'uml_behaviour' | 'data' | 'flow' | 'hardware' | 'ml' | 'business' | 'maps' | 'charts' | 'ux'

const GROUPS: readonly Group[] = ['architecture', 'cloud', 'uml_structure', 'uml_behaviour', 'data', 'flow', 'hardware', 'ml', 'business', 'maps', 'charts', 'ux']

/** Groups of the New diagram view, in the order shown. */
export const Group = {
  all: (): readonly Group[] => GROUPS,
  /** i18n key of the group's name. */
  key: (group: Group): string => `dgroup.${group}`,
}

/** How the boxes of a kind are placed; without one in layers along the flow. */
export type Layout =
  /** Every box below its parent. */
  | 'tree'
  /** The subject in the middle, its branches at both sides. */
  | 'mind-map'
  | 'ring'
  /** Frames as bands along the flow. */
  | 'lanes'
  /** Frames beside each other, a card below the other in each: all in one row, or so many of them. */
  | 'board'
  | 'board-2'
  | 'board-3'
  | 'board-5'
  /** The nine fields of a business model. */
  | 'canvas'
  /** A row for each branch. */
  | 'branches'
  /** Atoms at the ends of bonds of one length. */
  | 'bonds'
  /** Where someone put them: nothing is ever moved, whatever lies on what. */
  | 'free'

/** How the lines of a kind run; without one at right angles, by the nearest side. */
export type Lines =
  /** At right angles, out at the right and in at the left. */
  | 'onward'
  /** From below a parent to above its children, the first part shared. */
  | 'tree'
  | 'straight'
  | 'curved'
  | 'arc'

export interface KindRules {
  /** Node types this kind allows (first = default). */
  nodes: readonly string[]
  /** Edge types this kind allows (first = default). */
  edges: readonly string[]
}

interface KindInfo extends KindRules {
  /** A short tag for the header. */
  tag: string
  group: Group
  /** Lucide icon. */
  icon: string
  /** Drawn left to right: wide structures. */
  horizontal?: true
  layout?: Layout
  lines?: Lines
  /** Drawn from what its boxes say, not from places they have. */
  whole?: true
  /** Boxes have pins, and lines go from pin to pin. */
  pins?: true
}

const CLOUD = { tag: 'Cloud', group: 'cloud', nodes: ['service', 'zone', 'person', 'client', 'api-gateway', 'server', 'database', 'queue', 'external-system', 'note'], edges: ['uses', 'request', 'publish', 'dataflow'] } as const
const FLOW = ['step', 'start', 'end', 'decision', 'input-output', 'document', 'subprocess', 'manual', 'delay', 'database', 'connector', 'note'] as const
const BOARD = { group: 'business', nodes: ['section', 'entry', 'note'], edges: ['relation'] } as const

/** Every kind by the id its files carry, in the order the app offers them. */
const KINDS = {
  'high-level': {
    tag: 'Cloud',
    group: 'architecture',
    icon: 'cloud',
    nodes: ['service', 'zone', 'person', 'client', 'api-gateway', 'system', 'database', 'queue', 'external-system', 'note'],
    edges: ['uses', 'request', 'publish', 'dataflow'],
  },
  'c4-context': { tag: 'C4', group: 'architecture', icon: 'globe', nodes: ['person', 'system', 'external-system', 'note'], edges: ['uses'] },
  'c4-container': { tag: 'C4', group: 'architecture', icon: 'container', nodes: ['container', 'person', 'database', 'queue', 'external-system', 'note'], edges: ['uses'] },
  'c4-component': { tag: 'C4', group: 'architecture', icon: 'boxes', nodes: ['component', 'database', 'queue', 'external-system', 'container', 'note'], edges: ['uses'] },
  microservice: {
    tag: 'Services',
    group: 'architecture',
    icon: 'hexagon',
    horizontal: true,
    nodes: ['service', 'client', 'api-gateway', 'database', 'broker', 'queue', 'external-system', 'zone', 'note'],
    edges: ['request', 'publish', 'subscribe', 'uses'],
  },
  'dependency-graph': { tag: 'Graph', group: 'architecture', icon: 'share-2', horizontal: true, nodes: ['module', 'library', 'package', 'external-system', 'note'], edges: ['dependency', 'uses'] },
  gitflow: { tag: 'Git', group: 'architecture', icon: 'git-branch', horizontal: true, layout: 'branches', lines: 'curved', nodes: ['commit', 'branch', 'release', 'note'], edges: ['follows', 'merges'] },
  dataflow: { tag: 'DFD', group: 'architecture', icon: 'waypoints', horizontal: true, nodes: ['process', 'external-entity', 'datastore', 'trust-boundary', 'note'], edges: ['dataflow'] },
  'threat-model': { tag: 'STRIDE', group: 'architecture', icon: 'shield-exclamation-point', horizontal: true, nodes: ['process', 'external-entity', 'datastore', 'threat', 'mitigation', 'trust-boundary', 'note'], edges: ['dataflow', 'threatens', 'mitigates'] },

  aws: { ...CLOUD, tag: 'AWS', icon: 'cloud-cog' },
  'aws-3d': { tag: 'AWS 3D', group: 'cloud', icon: 'box', nodes: ['iso-service', 'iso-server', 'iso-database', 'iso-storage', 'iso-user', 'zone', 'note'], edges: ['uses', 'request', 'publish', 'dataflow'] },
  azure: { ...CLOUD, tag: 'Azure', icon: 'cloudy' },
  gcp: { ...CLOUD, tag: 'Google Cloud', icon: 'hexagon' },
  'ibm-cloud': { ...CLOUD, tag: 'IBM Cloud', icon: 'server-cog' },
  sap: { ...CLOUD, tag: 'SAP', icon: 'factory' },
  salesforce: { ...CLOUD, tag: 'Salesforce', icon: 'handshake' },
  citrix: { ...CLOUD, tag: 'Citrix', icon: 'monitor-speaker' },
  veeam: { ...CLOUD, tag: 'Veeam', icon: 'database-backup' },
  iot: { tag: 'IoT', group: 'cloud', icon: 'radio-tower', horizontal: true, nodes: ['device', 'sensor', 'actuator', 'edge-gateway', 'broker', 'service', 'database', 'client', 'packet', 'zone', 'note'], edges: ['publish', 'subscribe', 'link', 'wireless', 'request'] },
  network: {
    tag: 'Network',
    group: 'cloud',
    icon: 'network',
    nodes: ['server', 'router', 'network-switch', 'firewall', 'internet', 'access-point', 'load-balancer', 'workstation', 'laptop', 'phone', 'printer', 'ip-camera', 'nas', 'packet', 'zone', 'note'],
    edges: ['link', 'wireless', 'tunnel'],
  },
  homelab: { tag: 'Home lab', group: 'cloud', icon: 'house-wifi', nodes: ['server', 'router', 'network-switch', 'access-point', 'firewall', 'internet', 'nas', 'service', 'container', 'workstation', 'laptop', 'phone', 'smart-device', 'ip-camera', 'zone', 'note'], edges: ['link', 'wireless', 'tunnel', 'uses'] },
  rack: { tag: 'Rack', group: 'cloud', icon: 'server', layout: 'board', nodes: ['server-unit', 'rack', 'switch-unit', 'patch-panel', 'storage-unit', 'firewall-unit', 'ups', 'pdu', 'shelf', 'blank-panel', 'note'], edges: ['cable'] },
  protocol: { tag: 'TCP/UDP', group: 'cloud', icon: 'ethernet-port', horizontal: true, nodes: ['endpoint', 'packet', 'server', 'client', 'device', 'zone', 'note'], edges: ['udp', 'tcp', 'serial'] },

  'uml-class': {
    tag: 'UML',
    group: 'uml_structure',
    icon: 'braces',
    horizontal: true,
    nodes: ['class', 'interface', 'enum', 'package', 'note'],
    edges: ['association', 'inheritance', 'implementation', 'dependency', 'aggregation', 'composition'],
  },
  'uml-package': { tag: 'UML', group: 'uml_structure', icon: 'package', horizontal: true, nodes: ['package', 'class', 'interface', 'note'], edges: ['import', 'merge', 'dependency'] },
  'uml-component': {
    tag: 'UML',
    group: 'uml_structure',
    icon: 'component',
    horizontal: true,
    nodes: ['component', 'interface', 'package', 'database', 'queue', 'actor', 'note'],
    edges: ['dependency', 'uses', 'association'],
  },
  'uml-deployment': { tag: 'UML', group: 'uml_structure', icon: 'server', nodes: ['node', 'artifact', 'database', 'queue', 'external-system', 'note'], edges: ['uses', 'dependency'] },
  'uml-composite': { tag: 'UML', group: 'uml_structure', icon: 'square-stack', horizontal: true, nodes: ['role', 'structure', 'port', 'interface', 'note'], edges: ['joins', 'delegates', 'dependency'] },
  'uml-profile': { tag: 'UML', group: 'uml_structure', icon: 'stamp', nodes: ['stereotype', 'metaclass', 'enum', 'package', 'note'], edges: ['extension', 'inheritance', 'association', 'dependency'] },
  sysml: { tag: 'SysML', group: 'uml_structure', icon: 'blocks', nodes: ['sysml-block', 'requirement', 'constraint', 'package', 'note'], edges: ['composition', 'association', 'satisfy', 'verify', 'derive', 'refine', 'allocate'] },
  'uml-usecase': { tag: 'UML', group: 'uml_behaviour', icon: 'user-round', nodes: ['usecase', 'actor', 'system', 'note'], edges: ['association', 'include', 'extend', 'inheritance'] },
  'uml-sequence': { tag: 'UML', group: 'uml_behaviour', icon: 'arrow-right-left', whole: true, nodes: ['participant', 'actor', 'database', 'queue', 'external-system', 'note'], edges: ['message'] },
  'uml-communication': { tag: 'UML', group: 'uml_behaviour', icon: 'messages-square', lines: 'straight', nodes: ['object', 'actor', 'database', 'note'], edges: ['call', 'reply'] },
  'uml-activity': { tag: 'UML', group: 'uml_behaviour', icon: 'workflow', nodes: ['action', 'initial', 'decision', 'merge', 'fork', 'join', 'final', 'note'], edges: ['flow'] },
  'uml-state': { tag: 'UML', group: 'uml_behaviour', icon: 'circle-dot', nodes: ['state', 'initial', 'choice', 'final', 'note'], edges: ['transition'] },
  'uml-timing': { tag: 'UML', group: 'uml_behaviour', icon: 'square-function', whole: true, nodes: ['lifeline', 'note'], edges: ['stimulus'] },

  erd: { tag: 'ER', group: 'data', icon: 'table-2', horizontal: true, nodes: ['entity', 'note'], edges: ['relationship'] },
  sankey: { tag: 'Sankey', group: 'data', icon: 'waves', whole: true, nodes: ['stage', 'note'], edges: ['amount'] },

  flowchart: { tag: 'Flow', group: 'flow', icon: 'diamond', nodes: FLOW, edges: ['flow'] },
  workflow: { tag: 'Workflow', group: 'flow', icon: 'list-checks', horizontal: true, nodes: ['step', 'start', 'end', 'decision', 'person', 'service', 'document', 'subprocess', 'zone', 'note'], edges: ['flow', 'notifies'] },
  swimlane: { tag: 'Lanes', group: 'flow', icon: 'rows-4', horizontal: true, layout: 'lanes', nodes: ['step', 'lane', 'start', 'end', 'decision', 'input-output', 'document', 'subprocess', 'database', 'note'], edges: ['flow'] },
  bpmn: {
    tag: 'BPMN',
    group: 'flow',
    icon: 'circle-play',
    horizontal: true,
    layout: 'lanes',
    nodes: ['task', 'lane', 'start-event', 'intermediate-event', 'end-event', 'gateway', 'call-activity', 'data-object', 'datastore', 'note'],
    edges: ['sequence-flow', 'message-flow', 'association'],
  },
  'bpmn-choreography': { tag: 'BPMN', group: 'flow', icon: 'messages-square', horizontal: true, nodes: ['choreography-task', 'start-event', 'intermediate-event', 'end-event', 'gateway', 'note'], edges: ['sequence-flow'] },
  epc: { tag: 'EPC', group: 'flow', icon: 'refresh-cw', nodes: ['epc-function', 'epc-event', 'connector', 'organisation', 'information', 'note'], edges: ['flow', 'association'] },
  'circular-flow': { tag: 'Cycle', group: 'flow', icon: 'rotate-cw', layout: 'ring', lines: 'arc', nodes: ['step', 'decision', 'note'], edges: ['flow'] },
  'requirements-flow': { tag: 'Requirements', group: 'flow', icon: 'clipboard-list', nodes: ['requirement', 'step', 'decision', 'test-case', 'document', 'note'], edges: ['flow', 'derive', 'satisfy', 'verify', 'refine'] },
  'value-stream': { tag: 'VSM', group: 'flow', icon: 'truck', horizontal: true, nodes: ['production-step', 'inventory', 'supplier', 'customer', 'shipment', 'control', 'note'], edges: ['push', 'pull', 'information'] },
  'process-engineering': {
    tag: 'P&ID',
    group: 'flow',
    icon: 'factory',
    horizontal: true,
    nodes: ['tank', 'pump', 'valve', 'control-valve', 'heat-exchanger', 'reactor', 'distillation-column', 'compressor', 'filter', 'mixer', 'instrument', 'zone', 'note'],
    edges: ['pipe', 'instrument-line'],
  },
  'risk-tree': { tag: 'Risk', group: 'flow', icon: 'triangle-alert', layout: 'tree', lines: 'tree', nodes: ['risk', 'connector', 'outcome', 'mitigation', 'note'], edges: ['branch'] },

  'hw-block': {
    tag: 'Blocks',
    group: 'hardware',
    icon: 'cpu',
    horizontal: true,
    nodes: ['processor', 'memory', 'sensor', 'actuator', 'power-supply', 'clock-source', 'transceiver', 'peripheral', 'display', 'plug-connector', 'packet', 'zone', 'note'],
    edges: ['bus', 'data', 'control', 'power'],
  },
  'hw-architecture': { tag: 'SoC', group: 'hardware', icon: 'layers', nodes: ['processor', 'core', 'cache', 'interconnect', 'memory', 'accelerator', 'controller', 'peripheral', 'zone', 'note'], edges: ['bus', 'data', 'control'] },
  'hw-schematic': { tag: 'Board', group: 'hardware', icon: 'circuit-board', horizontal: true, pins: true, nodes: ['part', 'zone', 'note'], edges: ['net'] },
  'fpga-block': { tag: 'FPGA', group: 'hardware', icon: 'microchip', horizontal: true, pins: true, nodes: ['ip', 'zone', 'note'], edges: ['signal', 'clock', 'reset'] },
  logic: {
    tag: 'Logic',
    group: 'hardware',
    icon: 'binary',
    horizontal: true,
    lines: 'onward',
    nodes: ['and', 'or', 'not', 'nand', 'nor', 'xor', 'xnor', 'buffer', 'flip-flop', 'mux', 'input', 'output', 'zone', 'note'],
    edges: ['wire', 'bus'],
  },
  rtl: {
    tag: 'RTL',
    group: 'hardware',
    icon: 'square-function',
    horizontal: true,
    lines: 'onward',
    nodes: ['register', 'logic-block', 'mux', 'alu', 'adder', 'comparator', 'memory', 'fsm', 'input', 'output', 'zone', 'note'],
    edges: ['data', 'control', 'clock'],
  },
  pipeline: { tag: 'Pipeline', group: 'hardware', icon: 'chevrons-right', horizontal: true, nodes: ['pipeline-stage', 'register', 'memory', 'mux', 'alu', 'control', 'instruction', 'zone', 'note'], edges: ['data', 'forwarding', 'control'] },
  circuit: {
    tag: 'Circuit',
    group: 'hardware',
    icon: 'zap',
    horizontal: true,
    nodes: ['resistor', 'capacitor', 'inductor', 'diode', 'led', 'transistor', 'mosfet', 'op-amp', 'voltage-source', 'current-source', 'battery', 'ground', 'switch', 'fuse', 'lamp', 'motor', 'crystal', 'chip', 'note'],
    edges: ['wire'],
  },

  'nn-architecture': { tag: 'Model', group: 'ml', icon: 'brain-circuit', nodes: ['layer', 'block', 'note'], edges: ['forward', 'skip', 'attention'] },

  kanban: { tag: 'Kanban', group: 'business', icon: 'square-kanban', layout: 'board', nodes: ['card', 'column', 'note'], edges: ['relation'] },
  'story-map': { tag: 'Stories', group: 'business', icon: 'map', layout: 'board', nodes: ['story', 'activity', 'user-step', 'note'], edges: ['relation'] },
  gantt: { tag: 'Gantt', group: 'business', icon: 'chart-gantt', whole: true, nodes: ['job', 'milestone', 'note'], edges: ['after'] },
  pert: { tag: 'PERT', group: 'business', icon: 'route', horizontal: true, nodes: ['pert-task', 'milestone', 'note'], edges: ['after'] },
  timeline: { tag: 'Timeline', group: 'business', icon: 'calendar-range', whole: true, nodes: ['event', 'period', 'milestone', 'note'], edges: ['after'] },
  raci: { tag: 'RACI', group: 'business', icon: 'table-2', whole: true, nodes: ['duty', 'position', 'note'], edges: ['responsible', 'accountable', 'consulted', 'informed'] },
  'business-model-canvas': { ...BOARD, tag: 'Canvas', icon: 'layout-dashboard', layout: 'canvas' },
  swot: { ...BOARD, tag: 'SWOT', icon: 'grid-2x2', layout: 'board-2' },
  pestel: { ...BOARD, tag: 'PESTEL', icon: 'grid-3x3', layout: 'board-3' },
  'five-c': { ...BOARD, tag: '5C', icon: 'columns-3', layout: 'board-5' },
  't-chart': { ...BOARD, tag: 'T-chart', icon: 'columns-2', layout: 'board-2' },

  'mind-map': { tag: 'Mind map', group: 'maps', icon: 'brain', layout: 'mind-map', lines: 'curved', nodes: ['idea', 'topic', 'note'], edges: ['branch'] },
  'concept-map': { tag: 'Concepts', group: 'maps', icon: 'lightbulb', lines: 'straight', nodes: ['concept', 'topic', 'note'], edges: ['relation'] },
  'org-chart': { tag: 'Org', group: 'maps', icon: 'users', layout: 'tree', lines: 'tree', nodes: ['position', 'team', 'vacancy', 'note'], edges: ['branch', 'assists'] },
  tree: { tag: 'Tree', group: 'maps', icon: 'list-tree', layout: 'tree', lines: 'tree', nodes: ['item', 'topic', 'note'], edges: ['branch'] },
  'sentence-tree': { tag: 'Syntax', group: 'maps', icon: 'type', layout: 'tree', lines: 'straight', nodes: ['phrase', 'word', 'note'], edges: ['branch'] },
  fishbone: { tag: 'Ishikawa', group: 'maps', icon: 'fish-symbol', whole: true, nodes: ['cause', 'cause-group', 'effect', 'note'], edges: ['leads-to'] },

  chart: { tag: 'Chart', group: 'charts', icon: 'chart-column', whole: true, nodes: ['bars', 'line', 'area', 'slice', 'note'], edges: ['relation'] },
  venn: { tag: 'Venn', group: 'charts', icon: 'blend', whole: true, nodes: ['set', 'shared', 'note'], edges: ['relation'] },
  infographic: { tag: 'Info', group: 'charts', icon: 'presentation', layout: 'free', nodes: ['figure', 'heading', 'text', 'medallion', 'chevron', 'ribbon', 'zone', 'note'], edges: ['arrow', 'line', 'dashed'] },

  'ux-flow': { tag: 'UX', group: 'ux', icon: 'mouse-pointer-click', nodes: ['screen', 'start', 'action', 'decision', 'end', 'note'], edges: ['navigate'] },
  wireframe: {
    tag: 'Mock-up',
    group: 'ux',
    icon: 'app-window',
    layout: 'free',
    nodes: ['browser-window', 'phone-screen', 'heading', 'text', 'button', 'text-field', 'dropdown', 'checkbox', 'toggle', 'image', 'item-list', 'nav-bar', 'panel', 'note'],
    edges: ['navigate'],
  },
  floorplan: {
    tag: 'Floor plan',
    group: 'ux',
    icon: 'ruler-dimension-line',
    layout: 'free',
    nodes: ['room', 'wall', 'door', 'window', 'staircase', 'desk', 'table', 'chair', 'sofa', 'bed', 'wardrobe', 'kitchen', 'toilet', 'washbasin', 'bathtub', 'plant', 'text', 'note'],
    edges: ['line'],
  },
  'structural-formula': { tag: 'Formula', group: 'ux', icon: 'flask-conical', layout: 'bonds', lines: 'straight', nodes: ['atom', 'text', 'note'], edges: ['single-bond', 'double-bond', 'triple-bond', 'wedge-bond', 'hashed-bond'] },
  /** A blank canvas the user designs by hand: plain shapes and arrows. */
  freeform: {
    tag: 'Free',
    group: 'ux',
    icon: 'pen-tool',
    nodes: ['box', 'rounded', 'ellipse', 'diamond', 'hexagon', 'triangle', 'parallelogram', 'cloud', 'document', 'database', 'queue', 'person', 'actor', 'client', 'packet', 'zone', 'note', 'text'],
    edges: ['arrow', 'line', 'dashed'],
  },
} as const satisfies Record<string, KindInfo>

/** A kind is the id its files carry (`uml-class`). */
export type Kind = keyof typeof KINDS

const ALL = Object.keys(KINDS) as Kind[]
const info = (kind: Kind): KindInfo => KINDS[kind]

export const Kind = {
  all: (): readonly Kind[] => ALL,
  fromId: (id: string): Kind | null => (Object.hasOwn(KINDS, id) ? (id as Kind) : null),
  /** i18n key of the display name; `<key>.desc` is a one-line description. */
  key: (kind: Kind): string => `dkind.${kind}`,
  tag: (kind: Kind): string => info(kind).tag,
  group: (kind: Kind): Group => info(kind).group,
  icon: (kind: Kind): string => info(kind).icon,
  rules: (kind: Kind): KindRules => info(kind),
  horizontal: (kind: Kind): boolean => info(kind).horizontal === true,
  layout: (kind: Kind): Layout | null => info(kind).layout ?? null,
  lines: (kind: Kind): Lines | null => info(kind).lines ?? null,
  /** Whether what its boxes say gives them their places: nobody moves them. */
  isWhole: (kind: Kind): boolean => info(kind).whole === true,
  isHardware: (kind: Kind): boolean => info(kind).pins === true,
}

/** Edge types drawn dashed (asynchronous or "weak" relations). */
export const DASHED_EDGES: ReadonlySet<string> = new Set([
  'dashed', 'dependency', 'implementation', 'include', 'extend', 'import', 'merge', 'publish', 'subscribe', 'skip', 'attention', 'clock', 'reset',
  'wireless', 'tunnel', 'udp', 'message-flow', 'instrument-line', 'information', 'notifies', 'reply', 'satisfy', 'verify', 'derive', 'refine', 'allocate',
  'control', 'forwarding', 'assists', 'threatens', 'delegates',
])

const KEYWORD_EDGES: ReadonlySet<string> = new Set(['include', 'extend', 'import', 'merge', 'publish', 'subscribe', 'satisfy', 'verify', 'derive', 'refine', 'allocate', 'delegates'])

/** The keyword shown on an edge of this type (`«include»`). */
export const stereo = (edgeType: string): string | null => (KEYWORD_EDGES.has(edgeType) ? `«${edgeType}»` : null)
