/** A small diagram of the kinds that are more than boxes and lines, as an agent would write it. */

import type { Kind } from '../../src/core/diagrams/kinds'
import { Diagram, type EdgeData, type NodeData } from '../../src/core/diagrams/model'

type N = [id: string, type: string, label: string, data?: NodeData & { at?: [number, number]; text?: string }]
type E = [source: string, target: string, type?: string, label?: string, data?: EdgeData]

function make(kind: Kind, title: string, nodes: N[], edges: E[] = [], first = ''): Diagram {
  return {
    ...Diagram.default(),
    kind,
    title,
    nodes: nodes.map(([id, type, label, all = {}]) => {
      const { at, text, ...data } = all
      return { id, type, label, data, ...(text && { description: text }), ...(at && { position: { x: at[0], y: at[1] } }) }
    }),
    edges: edges.map(([source, target, type = first, label, data = {}], i) => ({ id: `e${i + 1}`, source, target, type, data, ...(label && { label }) })),
  }
}

const within = (...contains: string[]): NodeData => ({ contains })
const size = (w: number, h: number): NodeData => ({ size: { w, h } })

export const EXAMPLES: Diagram[] = [
  make('dependency-graph', 'Packages', [
    ['app', 'module', 'app'], ['core', 'module', 'core'], ['ui', 'module', 'ui'], ['db', 'module', 'store'], ['react', 'library', 'react', { technology: '19.2', tech: 'React' }], ['sqlite', 'library', 'sqlite', { technology: '3.54' }],
  ], [['app', 'core'], ['app', 'ui'], ['ui', 'react'], ['core', 'db'], ['db', 'sqlite'], ['ui', 'core']], 'dependency'),
  make('gitflow', 'Release 1.2', [
    ['main', 'branch', 'main'], ['develop', 'branch', 'develop'], ['feature', 'branch', 'feature/login'],
    ['c1', 'commit', 'init', { branch: 'main' }], ['c2', 'commit', '', { branch: 'develop' }], ['c3', 'commit', 'form', { branch: 'feature/login' }], ['c4', 'commit', 'checks', { branch: 'feature/login' }],
    ['c5', 'commit', 'merge login', { branch: 'develop' }], ['v1', 'release', 'v1.2.0', { branch: 'main' }],
  ], [['main', 'c1'], ['c1', 'c2'], ['c2', 'c3'], ['c3', 'c4'], ['c2', 'c5'], ['c4', 'c5', 'merges'], ['c1', 'v1'], ['c5', 'v1', 'merges']], 'follows'),
  make('threat-model', 'Payments', [
    ['net', 'trust-boundary', 'Our network', within('api', 'db')], ['user', 'external-entity', 'Customer'], ['api', 'process', 'Take payment', { number: '1' }], ['db', 'datastore', 'Payments', { number: 'D1' }],
    ['t1', 'threat', 'Forged webhook', { number: 'S1', text: 'Someone else calls the hook.' }], ['m1', 'mitigation', 'Signature is checked', { code: ['src/hooks.ts'] }],
  ], [['user', 'api', 'dataflow', 'card token'], ['api', 'db', 'dataflow', 'payment'], ['t1', 'api', 'threatens'], ['m1', 't1', 'mitigates']]),
  make('aws', 'Orders on AWS', [
    ['vpc', 'zone', 'VPC', { ...within('fn', 'db'), provider: 'aws', scope: 'vpc' }], ['web', 'client', 'Shop', { platform: 'web' }], ['gw', 'api-gateway', 'API', { provider: 'aws', service: 'Amazon API Gateway' }],
    ['fn', 'service', 'Orders', { provider: 'aws', service: 'AWS Lambda', category: 'serverless' }], ['db', 'database', 'Orders', { provider: 'aws', service: 'Amazon DynamoDB', category: 'data' }],
  ], [['web', 'gw', 'request'], ['gw', 'fn', 'request'], ['fn', 'db', 'uses']]),
  make('aws-3d', 'Orders in blocks', [
    ['u', 'iso-user', 'Customers'], ['cf', 'iso-service', 'CDN', { service: 'Amazon CloudFront', provider: 'aws', category: 'edge' }], ['ec2', 'iso-server', 'Shop', { service: 'Amazon EC2', provider: 'aws', category: 'compute' }],
    ['rds', 'iso-database', 'Orders', { service: 'Amazon RDS', provider: 'aws', category: 'data' }], ['s3', 'iso-storage', 'Pictures', { service: 'Amazon S3', provider: 'aws', category: 'storage' }],
  ], [['u', 'cf'], ['cf', 'ec2'], ['ec2', 'rds'], ['cf', 's3']], 'request'),
  make('iot', 'Greenhouse', [
    ['t', 'sensor', 'Air', { technology: 'DHT22' }], ['node', 'device', 'Node', { technology: 'ESP32' }], ['valve', 'actuator', 'Water'], ['mq', 'broker', 'Broker', { technology: 'MQTT', elements: ['air/temp', 'water/set'] }], ['app', 'client', 'App', { platform: 'mobile' }],
  ], [['t', 'node', 'link'], ['node', 'mq', 'publish', 'air/temp'], ['mq', 'app', 'subscribe', 'air/temp'], ['node', 'valve', 'wireless']]),
  make('network', 'Office', [
    ['net', 'internet', 'Internet'], ['fw', 'firewall', 'Firewall', { technology: '10.0.0.1' }], ['r', 'router', 'Router'], ['sw', 'network-switch', 'Switch', { technology: '24 ports' }], ['ap', 'access-point', 'Wi-Fi'],
    ['s', 'server', 'Files', { technology: '10.0.1.5' }], ['p', 'printer', 'Printer'], ['l', 'laptop', 'Laptop'],
  ], [['net', 'fw'], ['fw', 'r'], ['r', 'sw'], ['sw', 's'], ['sw', 'p'], ['sw', 'ap'], ['ap', 'l', 'wireless']], 'link'),
  make('rack', 'Room 1', [
    ['r1', 'rack', 'Rack A', { ...within('ups', 'web', 'sw', 'nas'), units: 12 }], ['sw', 'switch-unit', 'Core switch', { slot: 12, units: 1, technology: '48 × 10G' }], ['web', 'server-unit', 'web-01', { slot: 8, units: 2, technology: 'R760' }],
    ['nas', 'storage-unit', 'Backup', { slot: 4, units: 4 }], ['ups', 'ups', 'UPS', { slot: 1, units: 2, technology: '3 kVA' }], ['r2', 'rack', 'Rack B', within('pp', 'fw', 'b1')], ['pp', 'patch-panel', 'Patch panel'], ['fw', 'firewall-unit', 'Edge'], ['b1', 'blank-panel', ''],
  ], [['sw', 'web'], ['sw', 'nas']], 'cable'),
  make('protocol', 'Motor control', [
    ['panel', 'endpoint', 'Panel', { technology: '192.168.1.10:5005' }], ['motor', 'endpoint', 'Motor', { technology: '192.168.1.20:5005' }],
    ['set', 'packet', 'SetSpeed', { number: '0x01', fields: ['uint32 no little "number of the message"', 'int8 control - "what to do"', 'float32 speed little "rad/s"', 'uint8[4] reserved -'] }], ['state', 'packet', 'State', { number: '0x02', fields: ['uint32 no little', 'uint8:1 running -', 'uint8:7 error -', 'uint8 length -', 'uint8[length] text - "UTF-8"'] }],
  ], [['panel', 'set'], ['set', 'motor'], ['motor', 'state'], ['state', 'panel']], 'udp'),
  make('uml-composite', 'Player', [
    ['player', 'structure', 'Player', within('p1', 'dec', 'out')], ['p1', 'port', 'in'], ['dec', 'role', 'decoder : Decoder'], ['out', 'role', 'speaker : Output [1..2]'],
  ], [['p1', 'dec', 'delegates'], ['dec', 'out', 'joins']]),
  make('uml-profile', 'EJB', [['bean', 'stereotype', 'Bean', { elements: ['state : StateKind'] }], ['component', 'metaclass', 'Component'], ['kind', 'enum', 'StateKind', { values: ['stateless', 'stateful'] }]], [['bean', 'component', 'extension'], ['bean', 'kind', 'dependency']]),
  make('sysml', 'Drone', [
    ['drone', 'sysml-block', 'Drone', { elements: ['mass : kg'] }], ['rotor', 'sysml-block', 'Rotor', { elements: ['diameter : cm'] }], ['r1', 'requirement', 'Flight time', { number: 'R1', text: 'The drone flies 30 minutes with one charge.' }], ['c1', 'constraint', 'Lift', { elements: ['F = m · g'] }],
  ], [['drone', 'rotor', 'composition', undefined, { sourceCardinality: '1', targetCardinality: '4' }], ['drone', 'r1', 'satisfy'], ['c1', 'r1', 'refine']]),
  make('uml-communication', 'Order', [['c', 'actor', 'Customer'], ['shop', 'object', ': Shop'], ['cart', 'object', 'cart : Cart'], ['pay', 'object', ': Payments']], [
    ['c', 'shop', 'call', 'order()', { order: 1 }], ['shop', 'cart', 'call', 'total()', { order: 2 }], ['cart', 'shop', 'reply', 'amount', { order: 3 }], ['shop', 'pay', 'call', 'pay(amount)', { order: 4 }],
  ]),
  make('uml-timing', 'Door, seconds', [['s', 'lifeline', 'Sensor', { values: ['near', 'nobody'], points: ['0 nobody', '4 near', '12 nobody'] }], ['d', 'lifeline', 'Door', { values: ['open', 'moving', 'closed'], points: ['0 closed', '4.5 moving', '7 open', '15 moving', '17 closed'] }]], [['s', 'd', 'stimulus', 'open()', { value: 4.5 }]]),
  make('sankey', 'Energy, TWh', [['coal', 'stage', 'Coal'], ['gas', 'stage', 'Gas'], ['wind', 'stage', 'Wind'], ['power', 'stage', 'Electricity'], ['home', 'stage', 'Homes'], ['work', 'stage', 'Industry'], ['loss', 'stage', 'Losses']], [
    ['coal', 'power', 'amount', undefined, { value: 25 }], ['gas', 'power', 'amount', undefined, { value: 40 }], ['wind', 'power', 'amount', undefined, { value: 35 }], ['gas', 'home', 'amount', undefined, { value: 20 }],
    ['power', 'home', 'amount', undefined, { value: 38 }], ['power', 'work', 'amount', undefined, { value: 42 }], ['power', 'loss', 'amount', undefined, { value: 20 }],
  ]),
  make('flowchart', 'Login', [
    ['s', 'start', 'Start'], ['in', 'input-output', 'Name and password'], ['ok', 'decision', 'Right?'], ['home', 'step', 'Show home'], ['mail', 'subprocess', 'Reset password'], ['wait', 'delay', 'Wait a minute'], ['doc', 'document', 'Log entry'], ['hand', 'manual', 'Call support'], ['e', 'end', 'End'],
  ], [['s', 'in'], ['in', 'ok'], ['ok', 'home', 'flow', 'yes'], ['ok', 'wait', 'flow', 'no'], ['wait', 'mail'], ['mail', 'hand'], ['home', 'doc'], ['doc', 'e'], ['hand', 'e']], 'flow'),
  make('workflow', 'Publish an article', [['a', 'person', 'Author'], ['w', 'step', 'Write', { technology: 'Author' }], ['r', 'step', 'Review', { technology: 'Editor' }], ['d', 'decision', 'Good?'], ['p', 'service', 'Publish'], ['m', 'document', 'Newsletter']], [['a', 'w'], ['w', 'r'], ['r', 'd'], ['d', 'p', 'flow', 'yes'], ['d', 'w', 'flow', 'no'], ['p', 'm', 'notifies']], 'flow'),
  make('swimlane', 'Order', [
    ['l1', 'lane', 'Customer', within('s', 'order', 'get')], ['l2', 'lane', 'Shop', within('check', 'ok', 'cancel')], ['l3', 'lane', 'Warehouse', within('pack')],
    ['s', 'start', 'Start'], ['order', 'step', 'Order'], ['check', 'step', 'Check stock'], ['ok', 'decision', 'In stock?'], ['cancel', 'end', 'Cancel'], ['pack', 'step', 'Pack and send'], ['get', 'end', 'Receive'],
  ], [['s', 'order'], ['order', 'check'], ['check', 'ok'], ['ok', 'pack', 'flow', 'yes'], ['ok', 'cancel', 'flow', 'no'], ['pack', 'get']], 'flow'),
  make('bpmn', 'Claim', [
    ['l1', 'lane', 'Insured', within('s', 'send')], ['l2', 'lane', 'Insurance', within('got', 'check', 'x', 'pay', 'deny', 'e', 'doc')], ['s', 'start-event', 'Damage'], ['send', 'task', 'Report damage', { marker: 'send' }], ['got', 'intermediate-event', 'Report', { marker: 'message' }],
    ['check', 'task', 'Check claim', { marker: 'user' }], ['x', 'gateway', 'Covered?', { marker: 'exclusive' }], ['pay', 'task', 'Pay', { marker: 'service' }], ['deny', 'call-activity', 'Refuse'], ['e', 'end-event', 'Closed'], ['doc', 'data-object', 'Claim'],
  ], [['s', 'send'], ['send', 'got', 'message-flow'], ['got', 'check'], ['check', 'x'], ['x', 'pay', 'sequence-flow', 'yes'], ['x', 'deny', 'sequence-flow', 'no'], ['pay', 'e'], ['deny', 'e'], ['check', 'doc', 'association']], 'sequence-flow'),
  make('bpmn-choreography', 'Purchase', [['s', 'start-event', ''], ['o', 'choreography-task', 'Place order', { elements: ['Buyer', 'Seller'] }], ['g', 'gateway', '', { marker: 'parallel' }], ['p', 'choreography-task', 'Pay', { elements: ['Buyer', 'Bank'] }], ['d', 'choreography-task', 'Deliver', { elements: ['Seller', 'Buyer'] }], ['j', 'gateway', '', { marker: 'parallel' }], ['e', 'end-event', '']], [['s', 'o'], ['o', 'g'], ['g', 'p'], ['g', 'd'], ['p', 'j'], ['d', 'j'], ['j', 'e']], 'sequence-flow'),
  make('epc', 'Order', [['e1', 'epc-event', 'Order received'], ['f1', 'epc-function', 'Check stock'], ['x', 'connector', 'xor'], ['e2', 'epc-event', 'In stock'], ['e3', 'epc-event', 'Sold out'], ['org', 'organisation', 'Sales'], ['i', 'information', 'Stock list']], [['e1', 'f1'], ['f1', 'x'], ['x', 'e2'], ['x', 'e3'], ['org', 'f1', 'association'], ['i', 'f1', 'association']], 'flow'),
  make('circular-flow', 'Improve', [['p', 'step', 'Plan'], ['d', 'step', 'Do'], ['c', 'step', 'Check'], ['a', 'step', 'Act']], [['p', 'd'], ['d', 'c'], ['c', 'a'], ['a', 'p']], 'flow'),
  make('requirements-flow', 'Login', [['r1', 'requirement', 'Sign in', { number: 'R1', text: 'A user signs in with an address and a password.' }], ['r2', 'requirement', 'Lock out', { number: 'R1.1', text: 'After five wrong tries the account rests.' }], ['s', 'step', 'Sign-in service', { code: ['src/auth.ts'] }], ['t', 'test-case', 'Five wrong tries', { text: 'The sixth try is refused.' }]], [['r2', 'r1', 'derive'], ['s', 'r1', 'satisfy'], ['t', 'r2', 'verify']]),
  make('value-stream', 'Brackets', [['sup', 'supplier', 'Steel'], ['i1', 'inventory', '', { value: '5 days' }], ['p1', 'production-step', 'Stamp', { elements: ['C/T 1 s', 'C/O 60 min'] }], ['i2', 'inventory', '', { value: '4600' }], ['p2', 'production-step', 'Weld', { elements: ['C/T 39 s', 'uptime 100 %'] }], ['cus', 'customer', 'Assembly'], ['plan', 'control', 'Planning']], [['sup', 'i1', 'push'], ['i1', 'p1', 'push'], ['p1', 'i2', 'push'], ['i2', 'p2', 'pull'], ['p2', 'cus', 'push'], ['cus', 'plan', 'information', 'orders'], ['plan', 'sup', 'information', 'forecast'], ['plan', 'p1', 'information']]),
  make('process-engineering', 'Heating', [['t', 'tank', 'T-101', { value: '10 m³' }], ['p', 'pump', 'P-101'], ['v', 'control-valve', 'FV-101'], ['h', 'heat-exchanger', 'E-101'], ['r', 'reactor', 'R-101'], ['ti', 'instrument', 'TIC-101'], ['f', 'filter', 'F-101'], ['c', 'distillation-column', 'C-101']], [['t', 'p'], ['p', 'v'], ['v', 'h'], ['h', 'r'], ['r', 'f'], ['f', 'c'], ['ti', 'v', 'instrument-line'], ['r', 'ti', 'instrument-line']], 'pipe'),
  make('risk-tree', 'No water', [['top', 'risk', 'No water'], ['or', 'connector', 'or'], ['a', 'risk', 'Pump fails'], ['b', 'risk', 'Tank is empty', { value: '0.01' }], ['and', 'connector', 'and'], ['c', 'risk', 'Motor breaks', { value: '0.02' }], ['d', 'risk', 'Spare is missing', { value: '0.1' }]], [['top', 'or'], ['or', 'a'], ['or', 'b'], ['a', 'and'], ['and', 'c'], ['and', 'd']], 'branch'),
  make('hw-block', 'Motor board', [
    ['b', 'zone', 'Board', within('mcu', 'can', 'flash', 'psu', 'xo')], ['mcu', 'processor', 'Controller', { technology: 'STM32H743', value: '480 MHz' }], ['can', 'transceiver', 'CAN', { technology: 'TJA1051' }], ['flash', 'memory', 'Flash', { technology: 'W25Q128' }], ['psu', 'power-supply', 'Supply', { technology: '24 V → 3.3 V' }], ['xo', 'clock-source', 'Crystal', { technology: '25 MHz' }],
    ['enc', 'sensor', 'Encoder'], ['mot', 'actuator', 'Motor'], ['msg', 'packet', 'Status', { fields: ['uint32 no little', 'int8 control -'] }],
  ], [['mcu', 'can', 'data', 'FDCAN'], ['mcu', 'flash', 'bus', 'QSPI'], ['psu', 'mcu', 'power', '3.3 V'], ['xo', 'mcu', 'control'], ['enc', 'mcu', 'data', 'SPI 10 MHz'], ['mcu', 'mot', 'control', 'PWM'], ['can', 'msg', 'data']]),
  make('hw-architecture', 'SoC', [['cl', 'zone', 'Cluster', within('c0', 'c1', 'l2')], ['c0', 'core', 'Core 0', { technology: 'Cortex-A55' }], ['c1', 'core', 'Core 1', { technology: 'Cortex-A55' }], ['l2', 'cache', 'L2', { technology: '512 KB, 8-way' }], ['bus', 'interconnect', 'NoC'], ['ddr', 'controller', 'DDR'], ['npu', 'accelerator', 'NPU'], ['uart', 'peripheral', 'UART']], [['c0', 'l2', 'data'], ['c1', 'l2', 'data'], ['l2', 'bus', 'bus', 'ACE 128 bit'], ['bus', 'ddr'], ['bus', 'npu'], ['bus', 'uart']], 'bus'),
  make('logic', 'Full adder', [['a', 'input', 'A'], ['b', 'input', 'B'], ['ci', 'input', 'Cin'], ['x1', 'xor', ''], ['x2', 'xor', ''], ['a1', 'and', ''], ['a2', 'and', ''], ['o', 'or', ''], ['s', 'output', 'Sum'], ['co', 'output', 'Cout']], [['a', 'x1'], ['b', 'x1'], ['x1', 'x2'], ['ci', 'x2'], ['x2', 's'], ['a', 'a1'], ['b', 'a1'], ['x1', 'a2'], ['ci', 'a2'], ['a1', 'o'], ['a2', 'o'], ['o', 'co']], 'wire'),
  make('rtl', 'Counter', [['en', 'input', 'en'], ['clk', 'input', 'clk'], ['one', 'input', "8'd1"], ['add', 'adder', ''], ['mux', 'mux', ''], ['r', 'register', 'count_q'], ['cmp', 'comparator', ''], ['f', 'fsm', 'Control'], ['c', 'logic-block', 'Decoder'], ['q', 'output', 'count']], [
    ['one', 'add', 'data', undefined, { width: 8 }], ['add', 'mux', 'data', undefined, { targetPin: '1' }], ['r', 'mux', 'data', undefined, { targetPin: '0' }], ['mux', 'r', 'data', 'count_d', { width: 8 }], ['r', 'add', 'data'], ['r', 'cmp', 'data'], ['cmp', 'f', 'control'], ['f', 'c', 'data'], ['c', 'q', 'data'], ['en', 'mux', 'control'], ['clk', 'r', 'clock'],
  ]),
  make('pipeline', 'RISC-V', [['if', 'pipeline-stage', 'Fetch', { text: 'PC, I-cache' }], ['r1', 'register', 'IF/ID'], ['id', 'pipeline-stage', 'Decode'], ['r2', 'register', 'ID/EX'], ['ex', 'pipeline-stage', 'Execute'], ['r3', 'register', 'EX/WB'], ['wb', 'pipeline-stage', 'Write back'], ['i1', 'instruction', 'lw x1, 0(x2)', { cycle: 1, stages: ['IF', 'ID', 'EX', 'WB'] }], ['i2', 'instruction', 'add x3, x1, x4', { cycle: 2, stages: ['IF', 'ID', 'stall', 'EX', 'WB'] }], ['i3', 'instruction', 'sub x5, x3, x1', { cycle: 3, stages: ['IF', 'stall', 'ID', 'EX', 'WB'] }]], [['if', 'r1'], ['r1', 'id'], ['id', 'r2'], ['r2', 'ex'], ['ex', 'r3'], ['r3', 'wb'], ['wb', 'id', 'forwarding', 'rd']], 'data'),
  make('circuit', 'LED with a switch', [['v', 'battery', 'V1', { value: '9 V' }], ['s', 'switch', 'S1'], ['r', 'resistor', 'R1', { value: '330 Ω' }], ['d', 'led', 'D1'], ['g', 'ground', 'GND'], ['q', 'transistor', 'Q1', { value: 'BC547' }]], [['v', 's', 'wire', undefined, { sourcePin: '-', targetPin: '1' }], ['s', 'r', 'wire', undefined, { sourcePin: '2', targetPin: '1' }], ['r', 'd', 'wire', undefined, { sourcePin: '2', targetPin: 'A' }], ['d', 'q', 'wire', undefined, { sourcePin: 'K', targetPin: 'C' }], ['q', 'g', 'wire', undefined, { sourcePin: 'E' }]]),
  make('kanban', 'Sprint 4', [['todo', 'column', 'To do', within('a', 'b')], ['doing', 'column', 'Doing', { ...within('c'), value: '3' }], ['done', 'column', 'Done', within('d')], ['a', 'card', 'Export as PDF', { elements: ['export'], owner: 'Ada' }], ['b', 'card', 'Search in chats', { text: 'By words, over all projects.', elements: ['chat', 'search'] }], ['c', 'card', 'Usage per agent', { owner: 'Lin' }], ['d', 'card', 'Browser tabs']]),
  make('story-map', 'Shop', [['find', 'activity', 'Find', within('u1', 's1', 's2')], ['buy', 'activity', 'Buy', within('u2', 's3')], ['u1', 'user-step', 'Search'], ['s1', 'story', 'Search by name', { elements: ['v1'] }], ['s2', 'story', 'Filter by price', { elements: ['v2'] }], ['u2', 'user-step', 'Pay'], ['s3', 'story', 'Pay by card', { elements: ['v1'] }]]),
  make('gantt', 'Launch', [['d', 'job', 'Design', { start: '2027-01-04', end: '2027-01-15', progress: 100, section: 'Prepare', owner: 'Ada' }], ['b', 'job', 'Build', { duration: 21, progress: 40, section: 'Build', owner: 'Lin' }], ['t', 'job', 'Test', { duration: 10, section: 'Build' }], ['l', 'milestone', 'Launch', { section: 'Build' }], ['s', 'job', 'Support', { start: '2027-02-10', end: '2027-03-05', section: 'After' }]], [['d', 'b'], ['b', 't'], ['t', 'l'], ['l', 's']], 'after'),
  make('pert', 'House', [['a', 'pert-task', 'Dig', { duration: 5 }], ['b', 'pert-task', 'Pour foundations', { duration: 10 }], ['c', 'pert-task', 'Order windows', { duration: 3 }], ['d', 'pert-task', 'Walls', { duration: 20 }], ['e', 'milestone', 'Roof', {}], ['f', 'pert-task', 'Paint', { duration: null }]], [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'e'], ['d', 'e'], ['e', 'f']], 'after'),
  make('timeline', 'Web', [['a', 'event', 'First page', { start: '1991-08', text: 'The first web page goes online.' }], ['b', 'event', 'Mosaic', { start: '1993' }], ['c', 'milestone', 'JavaScript', { start: '1995-12' }], ['d', 'event', 'XHR', { start: '1999' }], ['p1', 'period', 'Browser war', { start: '1995', end: '2001', section: 'Browsers' }], ['p2', 'period', 'HTML 4', { start: '1997', end: '2004', section: 'Standards' }], ['p3', 'period', 'CSS 2', { start: '1998', end: '2011', section: 'Standards' }]]),
  make('raci', 'Release', [['d1', 'duty', 'Write the notes'], ['d2', 'duty', 'Test'], ['d3', 'duty', 'Publish'], ['p1', 'position', 'Developer'], ['p2', 'position', 'Tester'], ['p3', 'position', 'Product manager']], [['d1', 'p1', 'responsible'], ['d1', 'p3', 'accountable'], ['d2', 'p2', 'responsible'], ['d2', 'p2', 'accountable'], ['d2', 'p1', 'consulted'], ['d3', 'p1', 'responsible'], ['d3', 'p3', 'accountable'], ['d3', 'p2', 'informed']]),
  make('business-model-canvas', 'Bike rental', [
    ...['Key partners', 'Key activities', 'Key resources', 'Value propositions', 'Customer relationships', 'Channels', 'Customer segments', 'Cost structure', 'Revenue streams'].map((name, i): N => [`s${i}`, 'section', name, within(`c${i}`, ...(i === 3 ? ['c9'] : []))]),
    ...['City', 'Repair', 'Bikes', 'A bike in two minutes', 'Help by chat', 'App', 'Commuters', 'Repairs and staff', 'Rides'].map((name, i): N => [`c${i}`, 'entry', name]), ['c9', 'entry', 'No parking', { text: 'Leave it at any station.' }],
  ]),
  make('swot', 'Café', [['s', 'section', 'Strengths', within('a', 'b')], ['w', 'section', 'Weaknesses', within('c')], ['o', 'section', 'Opportunities', within('d')], ['t', 'section', 'Threats', within('e')], ['a', 'entry', 'Good beans'], ['b', 'entry', 'At the station'], ['c', 'entry', 'Few seats'], ['d', 'entry', 'Offices move in'], ['e', 'entry', 'Rents rise']]),
  make('mind-map', 'Holiday', [['h', 'topic', 'Holiday'], ['g', 'idea', 'Go'], ['s', 'idea', 'Sleep'], ['e', 'idea', 'Eat'], ['p', 'idea', 'Pack'], ['g1', 'idea', 'Train'], ['g2', 'idea', 'Bike'], ['s1', 'idea', 'Tent'], ['s2', 'idea', 'Hotel'], ['p1', 'idea', 'Passport'], ['p2', 'idea', 'Sun cream']], [['h', 'g'], ['h', 's'], ['h', 'e'], ['h', 'p'], ['g', 'g1'], ['g', 'g2'], ['s', 's1'], ['s', 's2'], ['p', 'p1'], ['p', 'p2']], 'branch'),
  make('concept-map', 'Plants', [['p', 'topic', 'Plants'], ['w', 'concept', 'Water'], ['l', 'concept', 'Light'], ['o', 'concept', 'Oxygen'], ['a', 'concept', 'Animals']], [['p', 'w', 'relation', 'need'], ['p', 'l', 'relation', 'need'], ['p', 'o', 'relation', 'make'], ['a', 'o', 'relation', 'breathe'], ['a', 'p', 'relation', 'eat']]),
  make('org-chart', 'Studio', [['c', 'position', 'Ada', { technology: 'Lead' }], ['x', 'position', 'Kim', { technology: 'Assistant' }], ['d', 'team', 'Design'], ['e', 'team', 'Engineering'], ['l', 'position', 'Lin', { technology: 'Engineer' }], ['v', 'vacancy', 'Engineer'], ['m', 'position', 'Mia', { technology: 'Designer' }]], [['c', 'd'], ['c', 'e'], ['e', 'l'], ['e', 'v'], ['d', 'm'], ['x', 'c', 'assists']], 'branch'),
  make('tree', 'Files', [['s', 'topic', 'src'], ['c', 'item', 'core'], ['m', 'item', 'main'], ['r', 'item', 'renderer'], ['d', 'item', 'diagrams'], ['t', 'item', 'store.ts']], [['s', 'c'], ['s', 'm'], ['s', 'r'], ['c', 'd'], ['c', 't']], 'branch'),
  make('sentence-tree', 'The cat sleeps', [['s', 'phrase', 'S'], ['np', 'phrase', 'NP'], ['vp', 'phrase', 'VP'], ['d', 'phrase', 'D'], ['n', 'phrase', 'N'], ['v', 'phrase', 'V'], ['w1', 'word', 'The'], ['w2', 'word', 'cat'], ['w3', 'word', 'sleeps']], [['s', 'np'], ['s', 'vp'], ['np', 'd'], ['np', 'n'], ['vp', 'v'], ['d', 'w1'], ['n', 'w2'], ['v', 'w3']], 'branch'),
  make('fishbone', 'Late trains', [['x', 'effect', 'Trains are late'], ['g1', 'cause-group', 'People'], ['g2', 'cause-group', 'Machines'], ['g3', 'cause-group', 'Track'], ['g4', 'cause-group', 'Weather'], ['a', 'cause', 'Too few drivers'], ['a1', 'cause', 'Low pay'], ['b', 'cause', 'Old engines'], ['c', 'cause', 'One track only'], ['d', 'cause', 'Snow on the points'], ['e', 'cause', 'Leaves']], [['g1', 'x'], ['g2', 'x'], ['g3', 'x'], ['g4', 'x'], ['a', 'g1'], ['a1', 'a'], ['b', 'g2'], ['c', 'g3'], ['d', 'g4'], ['e', 'g4']], 'leads-to'),
  make('chart', 'Requests', [['web', 'bars', 'Web', { points: ['Jan 120', 'Feb 180', 'Mar 160', 'Apr 220'] }], ['app', 'bars', 'App', { points: ['Jan 80', 'Feb 95', 'Mar 140', 'Apr 190'] }], ['goal', 'line', 'Goal', { points: ['Jan 100', 'Feb 130', 'Mar 160', 'Apr 200'] }]]),
  make('chart', 'Languages', [['ts', 'slice', 'TypeScript', { value: '62' }], ['css', 'slice', 'CSS', { value: '21' }], ['html', 'slice', 'HTML', { value: '17' }]]),
  make('chart', 'Latency', [['p95', 'area', 'p95', { points: ['Mon 210 ms', 'Tue 190 ms', 'Wed 260 ms', 'Thu 180 ms', 'Fri 175 ms'] }]]),
  make('venn', 'Skills', [['d', 'set', 'Design', { elements: ['Colour', 'Type'] }], ['c', 'set', 'Code', { elements: ['Tests'] }], ['b', 'set', 'Business', { elements: ['Prices'] }], ['dc', 'shared', 'Prototypes', { sets: ['d', 'c'] }], ['cb', 'shared', 'Metrics', { sets: ['c', 'b'] }], ['db', 'shared', 'Brand', { sets: ['d', 'b'] }], ['all', 'shared', 'Product', { sets: ['d', 'c', 'b'] }]]),
  make('infographic', 'Water', [['h', 'heading', 'A litre a day', { at: [40, 30] }], ['t', 'text', 'What a tap loses in a year.', { at: [40, 72] }], ['f1', 'figure', 'of all water is lost', { value: '30 %', at: [40, 120] }], ['f2', 'figure', 'litres per drop', { value: '5500', at: [260, 120] }], ['c1', 'chevron', 'Look', { at: [40, 280] }], ['c2', 'chevron', 'Mend', { at: [240, 280] }], ['c3', 'chevron', 'Save', { at: [440, 280] }], ['m', 'medallion', 'Close the tap', { number: '1', at: [520, 110] }], ['r', 'ribbon', 'Every drop counts', { at: [200, 390] }]]),
  make('wireframe', 'Sign in', [
    ['w', 'browser-window', 'Sign in', { ...within('n', 'h', 'f1', 'f2', 'c', 'b', 'b2', 'i', 'li'), ...size(760, 470), route: 'shop.example/login', at: [0, 0] }], ['n', 'nav-bar', 'Shop', { elements: ['Products', 'About'], ...size(758, 46), at: [1, 40] }], ['h', 'heading', 'Sign in', { at: [60, 120] }],
    ['f1', 'text-field', 'E-mail', { value: 'ada@example.org', at: [60, 170] }], ['f2', 'dropdown', 'Country', { value: 'Turkey', at: [60, 240] }], ['c', 'checkbox', 'Stay signed in', { value: 'on', at: [60, 312] }], ['b', 'button', 'Sign in', { at: [60, 352], ...size(110, 36) }], ['b2', 'button', 'Cancel', { marker: 'secondary', at: [184, 352], ...size(90, 36) }],
    ['i', 'image', '', { at: [400, 120], ...size(300, 160) }], ['li', 'item-list', 'News', { elements: ['Spring sale', 'New bikes'], at: [400, 300], ...size(300, 110) }], ['p', 'phone-screen', 'Home', { ...within('tg'), ...size(260, 470), at: [860, 0] }], ['tg', 'toggle', 'Dark', { value: 'on', at: [890, 60] }],
  ], [['b', 'p', 'navigate', 'Sign in']]),
  make('floorplan', 'Flat', [
    ['live', 'room', 'Living room', { ...within('sofa', 'table', 'ch', 'pl'), ...size(260, 240), value: '25 m²', at: [0, 0] }], ['bed', 'room', 'Bedroom', { ...within('b', 'w'), ...size(200, 240), value: '19 m²', at: [260, 0] }], ['bath', 'room', 'Bath', { ...within('tub', 'wc', 'wb'), ...size(200, 120), at: [260, 240] }], ['kit', 'room', 'Kitchen', { ...within('k', 'desk'), ...size(260, 120), at: [0, 240] }],
    ['sofa', 'sofa', '', { at: [20, 150] }], ['table', 'table', 'Table', { at: [130, 70] }], ['ch', 'chair', '', { rotation: 90, at: [216, 86] }], ['pl', 'plant', '', { at: [14, 200] }], ['b', 'bed', '', { at: [360, 60] }], ['w', 'wardrobe', '', { at: [280, 200] }], ['tub', 'bathtub', '', { at: [360, 310] }], ['wc', 'toilet', '', { at: [275, 318] }], ['wb', 'washbasin', '', { at: [310, 250] }],
    ['k', 'kitchen', '', { at: [10, 322] }], ['desk', 'desk', '', { at: [165, 270] }], ['d1', 'door', '', { at: [205, 195] }], ['win', 'window', '', { at: [60, -5] }], ['win2', 'window', '', { rotation: 90, at: [455, 80] }],
  ]),
  make('structural-formula', 'Aspirin', [
    ...['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((id): N => [id, 'atom', '']), ['c7', 'atom', ''], ['o1', 'atom', 'O'], ['o2', 'atom', 'OH'], ['o3', 'atom', 'O'], ['c8', 'atom', ''], ['o4', 'atom', 'O'], ['c9', 'atom', 'CH3'],
  ], [['c1', 'c2', 'double-bond'], ['c2', 'c3'], ['c3', 'c4', 'double-bond'], ['c4', 'c5'], ['c5', 'c6', 'double-bond'], ['c6', 'c1'], ['c1', 'c7'], ['c7', 'o1', 'double-bond'], ['c7', 'o2'], ['c2', 'o3'], ['o3', 'c8'], ['c8', 'o4', 'double-bond'], ['c8', 'c9']], 'single-bond'),
  make('structural-formula', 'Methane', [['c', 'atom', 'C'], ['h1', 'atom', 'H'], ['h2', 'atom', 'H'], ['h3', 'atom', 'H'], ['h4', 'atom', 'H']], [['c', 'h1'], ['c', 'h2'], ['c', 'h3', 'wedge-bond'], ['c', 'h4', 'hashed-bond']], 'single-bond'),
  make('freeform', 'Shapes', [['a', 'hexagon', 'Hexagon'], ['b', 'triangle', 'Triangle'], ['c', 'parallelogram', 'Parallelogram'], ['d', 'cloud', 'Cloud'], ['e', 'document', 'Document'], ['f', 'packet', 'Message', { fields: ['uint8 a -', 'uint16 b big'] }]], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'f']], 'arrow'),
]
