/** The kinds of diagrams and the notation each one allows. */

export type Group = 'architecture' | 'uml_structure' | 'uml_behaviour' | 'data' | 'ml' | 'hardware' | 'ux'

const GROUPS: readonly Group[] = ['architecture', 'uml_structure', 'uml_behaviour', 'data', 'ml', 'hardware', 'ux']

/** Groups of the New diagram view, in the order shown. */
export const Group = {
  all: (): readonly Group[] => GROUPS,
  /** i18n key of the group's name. */
  key: (group: Group): string => `dgroup.${group}`,
}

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
  /** Drawn left to right: wide structures. */
  horizontal?: true
}

/** Every kind by the id its files carry, in the order the app offers them. */
const KINDS = {
  'high-level': {
    tag: 'Cloud',
    group: 'architecture',
    nodes: ['service', 'zone', 'person', 'client', 'api-gateway', 'system', 'database', 'queue', 'external-system', 'note'],
    edges: ['uses', 'request', 'publish', 'dataflow'],
  },
  'c4-context': { tag: 'C4', group: 'architecture', nodes: ['person', 'system', 'external-system', 'note'], edges: ['uses'] },
  'c4-container': { tag: 'C4', group: 'architecture', nodes: ['container', 'person', 'database', 'queue', 'external-system', 'note'], edges: ['uses'] },
  'c4-component': { tag: 'C4', group: 'architecture', nodes: ['component', 'database', 'queue', 'external-system', 'container', 'note'], edges: ['uses'] },
  microservice: {
    tag: 'Services',
    group: 'architecture',
    horizontal: true,
    nodes: ['service', 'client', 'api-gateway', 'database', 'broker', 'queue', 'external-system', 'zone', 'note'],
    edges: ['request', 'publish', 'subscribe', 'uses'],
  },
  dataflow: { tag: 'DFD', group: 'architecture', horizontal: true, nodes: ['process', 'external-entity', 'datastore', 'trust-boundary', 'note'], edges: ['dataflow'] },
  'uml-class': {
    tag: 'UML',
    group: 'uml_structure',
    horizontal: true,
    nodes: ['class', 'interface', 'enum', 'package', 'note'],
    edges: ['association', 'inheritance', 'implementation', 'dependency', 'aggregation', 'composition'],
  },
  'uml-package': { tag: 'UML', group: 'uml_structure', horizontal: true, nodes: ['package', 'class', 'interface', 'note'], edges: ['import', 'merge', 'dependency'] },
  'uml-component': {
    tag: 'UML',
    group: 'uml_structure',
    horizontal: true,
    nodes: ['component', 'interface', 'package', 'database', 'queue', 'actor', 'note'],
    edges: ['dependency', 'uses', 'association'],
  },
  'uml-deployment': { tag: 'UML', group: 'uml_structure', nodes: ['node', 'artifact', 'database', 'queue', 'external-system', 'note'], edges: ['uses', 'dependency'] },
  'uml-usecase': { tag: 'UML', group: 'uml_behaviour', nodes: ['usecase', 'actor', 'system', 'note'], edges: ['association', 'include', 'extend', 'inheritance'] },
  'uml-sequence': { tag: 'UML', group: 'uml_behaviour', nodes: ['participant', 'actor', 'database', 'queue', 'external-system', 'note'], edges: ['message'] },
  'uml-activity': { tag: 'UML', group: 'uml_behaviour', nodes: ['action', 'initial', 'decision', 'merge', 'fork', 'join', 'final', 'note'], edges: ['flow'] },
  'uml-state': { tag: 'UML', group: 'uml_behaviour', nodes: ['state', 'initial', 'choice', 'final', 'note'], edges: ['transition'] },
  erd: { tag: 'ER', group: 'data', horizontal: true, nodes: ['entity', 'note'], edges: ['relationship'] },
  'nn-architecture': { tag: 'Model', group: 'ml', nodes: ['layer', 'block', 'note'], edges: ['forward', 'skip', 'attention'] },
  'hw-schematic': { tag: 'Board', group: 'hardware', horizontal: true, nodes: ['part', 'zone', 'note'], edges: ['net'] },
  'fpga-block': { tag: 'FPGA', group: 'hardware', horizontal: true, nodes: ['ip', 'zone', 'note'], edges: ['signal', 'clock', 'reset'] },
  'ux-flow': { tag: 'UX', group: 'ux', nodes: ['screen', 'start', 'action', 'decision', 'end', 'note'], edges: ['navigate'] },
  /** A blank canvas the user designs by hand: plain shapes and arrows. */
  freeform: {
    tag: 'Free',
    group: 'architecture',
    nodes: ['box', 'rounded', 'ellipse', 'diamond', 'database', 'queue', 'person', 'actor', 'client', 'zone', 'note', 'text'],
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
  rules: (kind: Kind): KindRules => info(kind),
  horizontal: (kind: Kind): boolean => info(kind).horizontal === true,
  isHardware: (kind: Kind): boolean => info(kind).group === 'hardware',
}

/** Edge types drawn dashed (asynchronous or "weak" relations). */
export const DASHED_EDGES: ReadonlySet<string> = new Set([
  'dashed', 'dependency', 'implementation', 'include', 'extend', 'import', 'merge', 'publish', 'subscribe', 'skip', 'attention', 'clock', 'reset',
])

const KEYWORD_EDGES: ReadonlySet<string> = new Set(['include', 'extend', 'import', 'merge', 'publish', 'subscribe'])

/** The keyword shown on an edge of this type (`«include»`). */
export const stereo = (edgeType: string): string | null => (KEYWORD_EDGES.has(edgeType) ? `«${edgeType}»` : null)
