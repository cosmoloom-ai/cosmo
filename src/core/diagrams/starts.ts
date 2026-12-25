/** What a new diagram begins with where two joined boxes would say nothing about its kind. */

import type { Kind } from './kinds'
import type { EdgeData, NodeData } from './model'

/** `label`: `#` the name of its type, with a number where there are several · `@word` a word of the language files (`dstart.word`) · else as it stands. */
export type StartBox = readonly [id: string, type: string, label?: string, data?: NodeData & { at?: readonly [x: number, y: number] }]
/** Without a type the first one of the kind. */
export type StartLine = readonly [source: string, target: string, type?: string, label?: string, data?: EdgeData]

export interface Start {
  nodes: readonly StartBox[]
  edges?: readonly StartLine[]
}

const within = (...contains: string[]): NodeData => ({ contains })
const size = (w: number, h: number): NodeData => ({ size: { w, h } })
/** Each box joined to the next one. */
const row = (...nodes: StartBox[]): Start => ({ nodes, edges: nodes.slice(1).map(([id], i) => [nodes[i]![0], id]) })

/** An app, and behind it a service with its data in a network of the maker. */
const cloud = (provider?: string): Start => ({
  nodes: [
    ['app', 'client', '#', { platform: 'web' }], ['net', 'zone', '#', { ...within('service', 'db'), ...(provider && { provider, scope: 'vpc' }) }],
    ['service', 'service', '#', { ...(provider && { provider }), category: 'compute' }], ['db', 'database', '#', { ...(provider && { provider }), category: 'data' }],
  ],
  edges: [['app', 'service', 'request'], ['service', 'db']],
})

export const STARTS: Partial<Record<Kind, Start>> = {
  gitflow: {
    nodes: [['main', 'branch', 'main'], ['develop', 'branch', 'develop'], ['c1', 'commit', '', { branch: 'main' }], ['c2', 'commit', '', { branch: 'develop' }], ['c3', 'commit', '', { branch: 'develop' }], ['v1', 'release', 'v1.0.0', { branch: 'main' }]],
    edges: [['main', 'c1'], ['c1', 'c2'], ['c2', 'c3'], ['c1', 'v1'], ['c3', 'v1', 'merges']],
  },
  'threat-model': { nodes: [['user', 'external-entity'], ['p1', 'process', '#', { number: '1' }], ['t1', 'threat']], edges: [['user', 'p1'], ['t1', 'p1', 'threatens']] },
  aws: cloud('aws'),
  azure: cloud('azure'),
  gcp: cloud('gcp'),
  'ibm-cloud': cloud(),
  sap: cloud(),
  salesforce: cloud(),
  citrix: cloud(),
  veeam: cloud(),
  'aws-3d': row(['user', 'iso-user'], ['app', 'iso-server'], ['db', 'iso-database']),
  iot: { nodes: [['sensor', 'sensor'], ['device', 'device'], ['broker', 'broker']], edges: [['sensor', 'device', 'link'], ['device', 'broker', 'publish']] },
  network: { nodes: [['internet', 'internet'], ['router', 'router'], ['switch', 'network-switch'], ['server', 'server'], ['laptop', 'laptop']], edges: [['internet', 'router'], ['router', 'switch'], ['switch', 'server'], ['switch', 'laptop']] },
  homelab: row(['internet', 'internet'], ['router', 'router'], ['server', 'server']),
  rack: { nodes: [['rack', 'rack', '#', { ...within('switch', 'web', 'ups'), units: 12 }], ['switch', 'switch-unit', '#', { slot: 12, units: 1 }], ['web', 'server-unit', '#', { slot: 9, units: 2 }], ['ups', 'ups', '#', { slot: 1, units: 2 }]] },
  protocol: row(['a', 'endpoint', 'A'], ['message', 'packet', '#', { number: '0x01', fields: ['uint32 no little', 'int8 control -', 'uint8[8] data -'] }], ['b', 'endpoint', 'B']),

  'uml-composite': { nodes: [['whole', 'structure', '#', within('port', 'a', 'b')], ['port', 'port', ''], ['a', 'role', 'a : A'], ['b', 'role', 'b : B']], edges: [['port', 'a', 'delegates'], ['a', 'b', 'joins']] },
  'uml-profile': { nodes: [['stereotype', 'stereotype'], ['metaclass', 'metaclass', 'Class']], edges: [['stereotype', 'metaclass', 'extension']] },
  sysml: { nodes: [['block', 'sysml-block'], ['part', 'sysml-block'], ['r1', 'requirement', '#', { number: 'R1' }]], edges: [['block', 'part', 'composition'], ['block', 'r1', 'satisfy']] },
  'uml-communication': { nodes: [['a', 'actor'], ['b', 'object', ': A'], ['c', 'object', ': B']], edges: [['a', 'b', 'call', 'request()', { order: 1 }], ['b', 'c', 'call', 'read()', { order: 2 }]] },
  'uml-timing': {
    nodes: [['a', 'lifeline', 'A', { values: ['1', '0'], points: ['0 0', '2 1', '6 0'] }], ['b', 'lifeline', 'B', { values: ['1', '0'], points: ['0 0', '3 1', '8 0'] }]],
    edges: [['a', 'b', 'stimulus', undefined, { value: 3 }]],
  },

  flowchart: { nodes: [['start', 'start'], ['a', 'step'], ['ok', 'decision'], ['b', 'step'], ['c', 'step'], ['end', 'end']], edges: [['start', 'a'], ['a', 'ok'], ['ok', 'b', 'flow', '@yes'], ['ok', 'c', 'flow', '@no'], ['b', 'end'], ['c', 'end']] },
  workflow: row(['start', 'start'], ['a', 'step'], ['b', 'step'], ['end', 'end']),
  swimlane: { nodes: [['l1', 'lane', '#', within('start', 'a')], ['l2', 'lane', '#', within('b', 'end')], ['start', 'start'], ['a', 'step'], ['b', 'step'], ['end', 'end']], edges: [['start', 'a'], ['a', 'b'], ['b', 'end']] },
  bpmn: {
    nodes: [['lane', 'lane', '#', within('start', 'a', 'x', 'b', 'c', 'end')], ['start', 'start-event', ''], ['a', 'task'], ['x', 'gateway', '', { marker: 'exclusive' }], ['b', 'task'], ['c', 'task'], ['end', 'end-event', '']],
    edges: [['start', 'a'], ['a', 'x'], ['x', 'b', 'sequence-flow', '@yes'], ['x', 'c', 'sequence-flow', '@no'], ['b', 'end'], ['c', 'end']],
  },
  'bpmn-choreography': row(['start', 'start-event', ''], ['a', 'choreography-task', '#', { elements: ['A', 'B'] }], ['b', 'choreography-task', '#', { elements: ['B', 'A'] }], ['end', 'end-event', '']),
  epc: row(['a', 'epc-event'], ['b', 'epc-function'], ['c', 'epc-event']),
  'requirements-flow': { nodes: [['r1', 'requirement', '#', { number: 'R1' }], ['a', 'step'], ['t', 'test-case']], edges: [['a', 'r1', 'satisfy'], ['t', 'r1', 'verify']] },
  'risk-tree': { nodes: [['top', 'risk'], ['or', 'connector', 'or'], ['a', 'risk'], ['b', 'risk']], edges: [['top', 'or'], ['or', 'a'], ['or', 'b']] },

  'hw-block': { nodes: [['supply', 'power-supply'], ['cpu', 'processor'], ['memory', 'memory'], ['sensor', 'sensor']], edges: [['supply', 'cpu', 'power'], ['cpu', 'memory', 'bus'], ['sensor', 'cpu', 'data']] },
  'hw-architecture': { nodes: [['c0', 'core'], ['c1', 'core'], ['cache', 'cache'], ['bus', 'interconnect'], ['memory', 'memory'], ['uart', 'peripheral']], edges: [['c0', 'cache', 'data'], ['c1', 'cache', 'data'], ['cache', 'bus'], ['bus', 'memory'], ['bus', 'uart']] },
  logic: { nodes: [['a', 'input', 'A'], ['b', 'input', 'B'], ['g', 'and', ''], ['y', 'output', 'Y']], edges: [['a', 'g'], ['b', 'g'], ['g', 'y']] },
  rtl: { nodes: [['d', 'input', 'd'], ['clk', 'input', 'clk'], ['r', 'register', 'q'], ['y', 'output', 'y']], edges: [['d', 'r', 'data', undefined, { targetPin: 'D' }], ['clk', 'r', 'clock', undefined, { targetPin: 'CLK' }], ['r', 'y', 'data', undefined, { sourcePin: 'Q' }]] },
  pipeline: {
    nodes: [['a', 'pipeline-stage'], ['r', 'register', ''], ['b', 'pipeline-stage'], ['i1', 'instruction', '#', { cycle: 1, stages: ['A', 'B'] }], ['i2', 'instruction', '#', { cycle: 2, stages: ['A', 'B'] }]],
    edges: [['a', 'r'], ['r', 'b']],
  },
  circuit: {
    nodes: [['g1', 'ground', ''], ['v1', 'battery', 'V1', { value: '9 V', rotation: 180 }], ['r1', 'resistor', 'R1', { value: '330 Ω' }], ['d1', 'led', 'D1'], ['g', 'ground', '']],
    edges: [['g1', 'v1', 'wire', undefined, { targetPin: '-' }], ['v1', 'r1', 'wire', undefined, { sourcePin: '+', targetPin: '1' }], ['r1', 'd1', 'wire', undefined, { sourcePin: '2', targetPin: '1' }], ['d1', 'g', 'wire', undefined, { sourcePin: '2' }]],
  },
  'wireless-network': {
    nodes: [['core', 'tower-server'], ['macro', 'macrocell'], ['home', 'cell', '#', within('femto', 'phone')], ['femto', 'femtocell'], ['phone', 'mobile-phone']],
    edges: [['core', 'macro', 'link'], ['macro', 'femto', 'radio'], ['femto', 'phone', 'radio']],
  },
  'rf-bench': {
    nodes: [['source', 'signal-generator'], ['mixer', 'mixer'], ['lo', 'oscillator', 'LO'], ['amp', 'amplifier'], ['tx', 'antenna'], ['analyzer', 'spectrum-analyzer']],
    edges: [['source', 'mixer', 'rf'], ['lo', 'mixer', 'rf'], ['mixer', 'amp', 'rf'], ['amp', 'tx', 'rf'], ['amp', 'analyzer', 'probe']],
  },

  kanban: { nodes: [['todo', 'column', '@todo', within('a')], ['doing', 'column', '@doing', { value: '3' }], ['done', 'column', '@done'], ['a', 'card']] },
  'story-map': { nodes: [['a', 'activity', '#', within('a1', 'a2')], ['b', 'activity', '#', within('b1', 'b2')], ['a1', 'user-step'], ['a2', 'story'], ['b1', 'user-step'], ['b2', 'story']] },

  wireframe: {
    nodes: [
      ['w', 'browser-window', '#', { ...within('nav', 'h', 'field', 'ok', 'picture'), ...size(720, 440), route: 'example.org', at: [0, 0] }], ['nav', 'nav-bar', '#', { elements: ['A', 'B'], ...size(718, 46), at: [1, 40] }], ['h', 'heading', '#', { at: [50, 120] }],
      ['field', 'text-field', '#', { at: [50, 170] }], ['ok', 'button', '#', { at: [50, 250], ...size(110, 36) }], ['picture', 'image', '', { at: [380, 120], ...size(290, 180) }],
    ],
  },
}
