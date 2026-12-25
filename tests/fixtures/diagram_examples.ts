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
  make('requirements-flow', 'Login', [['r1', 'requirement', 'Sign in', { number: 'R1', text: 'A user signs in with an address and a password.' }], ['r2', 'requirement', 'Lock out', { number: 'R1.1', text: 'After five wrong tries the account rests.' }], ['s', 'step', 'Sign-in service', { code: ['src/auth.ts'] }], ['t', 'test-case', 'Five wrong tries', { text: 'The sixth try is refused.' }]], [['r2', 'r1', 'derive'], ['s', 'r1', 'satisfy'], ['t', 'r2', 'verify']]),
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
  make('wireless-network', 'City and home', [
    ['net', 'internet', 'Internet'], ['core', 'tower-server', 'Backhaul'], ['gps', 'satellite', 'GPS'], ['sat', 'satellite', 'Sat-Com'], ['plane', 'aircraft', 'Aeronautical communications'],
    ['area', 'coverage', 'Macrocell', within('macro', 'user', 'pico', 'home', 'far', 'near')], ['macro', 'macrocell', '', { technology: '1.8 GHz' }], ['user', 'mobile-phone', 'Phone'],
    ['pico', 'cell', 'Picocell', within('ps', 'pp')], ['ps', 'small-cell', '', { technology: '3.5 GHz' }], ['pp', 'mobile-phone', ''],
    ['home', 'cell', 'Femtocell', within('fs', 'fp')], ['fs', 'femtocell', ''], ['fp', 'mobile-phone', ''],
    ['far', 'cell', 'Relay', within('rs', 'rt')], ['rs', 'relay', ''], ['rt', 'tablet', ''],
    ['near', 'cell', 'D2D (ad hoc)', within('d1', 'd2')], ['d1', 'mobile-phone', ''], ['d2', 'mobile-phone', ''],
  ], [
    ['net', 'core', 'link'], ['core', 'macro', 'link', 'fibre'], ['core', 'fs', 'link'], ['macro', 'user'], ['macro', 'ps'], ['macro', 'rs'], ['ps', 'pp'], ['fs', 'fp'], ['rs', 'rt'], ['d1', 'd2'],
    ['gps', 'plane', 'satellite-link', 'navigation'], ['sat', 'plane', 'satellite-link'], ['plane', 'macro'],
  ], 'radio'),
  make('rf-bench', 'Measuring a transceiver', [
    ['sim', 'zone', 'Simulation', within('studio', 'model', 'pc')], ['studio', 'software', 'Waveforms'], ['model', 'software', 'Channel model'], ['pc', 'bench-computer', 'Workstation'],
    ['lab', 'zone', 'Test and measurement', within('gpib', 'gen', 'vsa', 'spec')], ['gpib', 'bus-bar', 'GPIB'], ['gen', 'signal-generator', 'Signal generator'], ['vsa', 'vector-analyzer', 'Vector signal analyzer'], ['spec', 'spectrum-analyzer', 'Spectrum analyzer'],
    ['hw', 'zone', 'Hardware', within('bb', 'dac', 'lpf', 'mix', 'lo', 'bpf', 'pa', 'tx', 'rx', 'rbpf', 'lna', 'rmix', 'rlo', 'rlpf', 'adc', 'rbb')],
    ['bb', 'processor', 'Baseband and MAC'], ['dac', 'dac', ''], ['lpf', 'low-pass', '', { value: '20 MHz' }], ['mix', 'mixer', ''], ['lo', 'oscillator', 'LO', { value: '2.4 GHz' }], ['bpf', 'band-pass', ''], ['pa', 'amplifier', 'PA', { value: '27 dBm' }], ['tx', 'antenna', ''],
    ['rx', 'antenna', ''], ['rbpf', 'band-pass', ''], ['lna', 'amplifier', 'LNA', { value: '15 dB' }], ['rmix', 'mixer', ''], ['rlo', 'oscillator', 'LO'], ['rlpf', 'low-pass', ''], ['adc', 'adc', ''], ['rbb', 'processor', 'Baseband and MAC'],
  ], [
    ['studio', 'pc', 'data'], ['model', 'pc', 'data'], ['pc', 'gpib', 'bus'], ['gpib', 'gen', 'bus'], ['gpib', 'vsa', 'bus'], ['gpib', 'spec', 'bus'], ['gen', 'mix', 'probe', 'IF'], ['pa', 'spec', 'probe'], ['rlpf', 'vsa', 'probe'],
    ['bb', 'dac'], ['dac', 'lpf'], ['lpf', 'mix'], ['lo', 'mix'], ['mix', 'bpf'], ['bpf', 'pa'], ['pa', 'tx'], ['tx', 'rx', 'radio', 'multipath'], ['rx', 'rbpf'], ['rbpf', 'lna'], ['lna', 'rmix'], ['rlo', 'rmix'], ['rmix', 'rlpf'], ['rlpf', 'adc'], ['adc', 'rbb'],
  ], 'rf'),
  make('rf-bench', 'Front end with one antenna', [
    ['i', 'dac', ''], ['q', 'dac', ''], ['mod', 'iq-modulator', ''], ['ref', 'oscillator', '10 MHz'], ['pll', 'synthesizer', '', { value: '1.2 GHz' }], ['x2', 'frequency-multiplier', '', { value: 'N = 2' }], ['shift', 'phase-shifter', ''], ['pa', 'amplifier', 'PA'], ['iso', 'isolator', ''],
    ['cpl', 'coupler', '', { value: '20 dB' }], ['dup', 'duplexer', ''], ['array', 'antenna-array', '', { value: '4 × 4' }], ['lim', 'limiter', ''], ['lna', 'amplifier', 'LNA'], ['stop', 'band-stop', ''], ['sw', 'rf-switch', ''], ['load', 'termination', ''], ['demod', 'iq-demodulator', ''], ['ai', 'adc', ''], ['aq', 'adc', ''],
    ['det', 'detector', ''], ['circ', 'circulator', ''], ['div', 'frequency-divider', '', { value: 'N = 8' }],
    ['meter', 'power-meter', 'Power meter'], ['count', 'frequency-counter', 'Counter'], ['noise', 'noise-source', 'Noise source'], ['supply', 'bench-supply', 'Supply'], ['fading', 'channel-emulator', 'Channel emulator'],
  ], [
    ['i', 'mod'], ['q', 'mod'], ['ref', 'pll'], ['pll', 'x2'], ['x2', 'mod'], ['mod', 'shift'], ['shift', 'pa'], ['pa', 'iso'], ['iso', 'cpl'], ['cpl', 'dup'], ['dup', 'array'], ['dup', 'lim'], ['lim', 'lna'], ['lna', 'stop'], ['stop', 'sw'], ['sw', 'demod'], ['sw', 'load'], ['demod', 'ai'], ['demod', 'aq'],
    ['cpl', 'meter', 'probe'], ['pll', 'div'], ['div', 'count'], ['noise', 'lna', 'probe'], ['supply', 'pa', 'power', '28 V'], ['fading', 'circ'], ['circ', 'det'], ['circ', 'load'],
  ], 'rf'),
  make('kanban', 'Sprint 4', [['todo', 'column', 'To do', within('a', 'b')], ['doing', 'column', 'Doing', { ...within('c'), value: '3' }], ['done', 'column', 'Done', within('d')], ['a', 'card', 'Export as PDF', { elements: ['export'], owner: 'Ada' }], ['b', 'card', 'Search in chats', { text: 'By words, over all projects.', elements: ['chat', 'search'] }], ['c', 'card', 'Usage per agent', { owner: 'Lin' }], ['d', 'card', 'Browser tabs']]),
  make('story-map', 'Shop', [['find', 'activity', 'Find', within('u1', 's1', 's2')], ['buy', 'activity', 'Buy', within('u2', 's3')], ['u1', 'user-step', 'Search'], ['s1', 'story', 'Search by name', { elements: ['v1'] }], ['s2', 'story', 'Filter by price', { elements: ['v2'] }], ['u2', 'user-step', 'Pay'], ['s3', 'story', 'Pay by card', { elements: ['v1'] }]]),
  make('wireframe', 'Sign in', [
    ['w', 'browser-window', 'Sign in', { ...within('n', 'h', 'f1', 'f2', 'c', 'b', 'b2', 'i', 'li'), ...size(760, 470), route: 'shop.example/login', at: [0, 0] }], ['n', 'nav-bar', 'Shop', { elements: ['Products', 'About'], ...size(758, 46), at: [1, 40] }], ['h', 'heading', 'Sign in', { at: [60, 120] }],
    ['f1', 'text-field', 'E-mail', { value: 'ada@example.org', at: [60, 170] }], ['f2', 'dropdown', 'Country', { value: 'Turkey', at: [60, 240] }], ['c', 'checkbox', 'Stay signed in', { value: 'on', at: [60, 312] }], ['b', 'button', 'Sign in', { at: [60, 352], ...size(110, 36) }], ['b2', 'button', 'Cancel', { marker: 'secondary', at: [184, 352], ...size(90, 36) }],
    ['i', 'image', '', { at: [400, 120], ...size(300, 160) }], ['li', 'item-list', 'News', { elements: ['Spring sale', 'New bikes'], at: [400, 300], ...size(300, 110) }], ['p', 'phone-screen', 'Home', { ...within('tg'), ...size(260, 470), at: [860, 0] }], ['tg', 'toggle', 'Dark', { value: 'on', at: [890, 60] }],
  ], [['b', 'p', 'navigate', 'Sign in']]),
  make('freeform', 'Shapes', [['a', 'hexagon', 'Hexagon'], ['b', 'triangle', 'Triangle'], ['c', 'parallelogram', 'Parallelogram'], ['d', 'cloud', 'Cloud'], ['e', 'document', 'Document'], ['f', 'packet', 'Message', { fields: ['uint8 a -', 'uint16 b big'] }]], [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['e', 'f']], 'arrow'),
]
