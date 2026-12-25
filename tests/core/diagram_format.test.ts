import { describe, expect, it } from 'vitest'
import { designGuide } from '../../src/core/design_guide'
import { linesToPins, linesToPorts } from '../../src/core/diagrams/hw'
import { Group, Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll } from '../../src/core/diagrams/layout'
import { Diagram, type Node } from '../../src/core/diagrams/model'
import { formatRules } from '../../src/core/diagrams/prompt'
import { problems } from '../../src/core/diagrams/rules'
import { build } from '../../src/core/diagrams/scene'
import { CATEGORIES, categoryIcon, roleIcon, ROLES } from '../../src/core/diagrams/scene/glyphs'
import { Store } from '../../src/core/store'

// Agents draw by these texts: what they say has to be what the app reads and draws.
const guide = (kind: Kind): Promise<string> => designGuide(new Store('/none'), 'diagram', kind)
const draw = (kind: Kind, nodes: Node[]): ReturnType<typeof build> => build(arrangeAll({ ...Diagram.default(), kind, nodes }), { t: (key) => key })
const iconsOf = (scene: ReturnType<typeof build>): string[] => scene.items.flatMap((i) => (i.kind === 'icon' && i.icon.kind === 'lucide' ? [i.icon.name] : []))

/** One of each field that the rules name, as they say it is written. */
const NODE_DATA: Record<string, unknown> = {
  tech: 'Redis', code: ['src/**'], security: ['TLS 1.3'], contains: ['b'], platform: 'web', provider: 'aws', scope: 'subnet', region: 'eu-central-1', exposure: 'public', service: 'Amazon S3', category: 'storage',
  mlRole: 'llm', technology: 'Node 24', responsibilities: ['Orders'], elements: ['orders'], number: 'D1', stereotype: 'layer', values: ['OPEN'], attributes: [{ name: 'id', type: 'UUID', visibility: '-' }],
  methods: [{ name: 'pay', params: 'by: Card', returns: 'Receipt', visibility: '+' }], entry: 'start timer', exit: 'stop timer',
  columns: [{ name: 'id', type: 'uuid', pk: true }, { name: 'user_id', type: 'uuid', fk: 'users.id', nullable: true, unique: true, default: 'x' }], layer: 'Conv2d', params: { out_channels: 64 }, outShape: '[B, 64]',
  paramCount: null, repeat: 12, part: 'mcu', partNumber: null, package: 'UFQFPN-32', voltage: '3.3 V', pins: [{ name: 'I2C1', number: null, dir: 'io', net: 'I2C1' }], ipType: 'dma', vendorIp: 'axi_dma', clockDomain: 'sys',
  ports: [{ name: 'm_axis', dir: 'out', width: 64, iface: 'AXI4-Stream', clock: 'aclk', reset: 'aresetn' }], frequency: '100 MHz', route: '/pay',
  value: '42 %', start: '2027-01-15', end: '2027-02-01', duration: 3, progress: 50, section: 'Phase 1', owner: 'Ada', points: ['0 Idle', '12.5 Busy'], fields: ['uint32 no little "number of the message"', 'int8 control -'],
  units: 2, slot: 4, branch: 'main', stages: ['IF', 'ID', 'stall', 'EX'], cycle: 1, marker: 'message', sets: ['a', 'b'], rotation: 90, size: { w: 200, h: 120 },
}
const EDGE_DATA: Record<string, unknown> = {
  technology: 'REST', sourceCardinality: '1', targetCardinality: '0..*', order: 1, messageType: 'sync', fragment: 'alt [paid]', guard: '[paid]', trigger: 'Tap Pay', net: '+3V3', bus: 'I2C', address: '0x76', voltage: '3.3 V',
  sourcePin: 'I2C1', targetPin: 'I2C1', iface: 'AXI4', width: 64, clockDomain: 'sys', frequency: null, cdc: '2FF', value: 12,
}

it.each(Kind.all())('the rules of %s name what the app reads', async (kind) => {
  const rules = formatRules(kind)
  const { nodes, edges } = Kind.rules(kind)
  expect(rules).toContain(`- types of nodes: ${nodes.join(', ')}\n- types of edges: ${edges.join(', ')}\n`)
  const named = new Set([...rules.matchAll(/`data\.(\w+)`/g)].map(([, name]) => name!))
  for (const name of named) expect(name in NODE_DATA || name in EDGE_DATA, name).toBe(true)
  // Written as the rules say, nothing is lost or turned into something else.
  const pick = (all: Record<string, unknown>): { data?: object } => {
    const data = Object.entries(all).filter(([name]) => named.has(name) && name !== 'contains')
    return data.length ? { data: Object.fromEntries(data) } : {}
  }
  const raw = { version: 1, kind, title: 'T', nodes: ['a', 'b'].map((id) => ({ id, type: nodes[0], label: id, ...pick(NODE_DATA) })), edges: [{ id: 'e', source: 'a', target: 'b', type: edges[0], ...pick(EDGE_DATA) }] }
  expect(Diagram.toJson(Diagram.from(raw))).toEqual(raw)
  expect(build(arrangeAll(Diagram.from(raw)), { t: (key) => key }).boxes.size).toBe(2)
  // The example is one, and the whole text stays short.
  const text = await guide(kind)
  const example = JSON.parse(text.split('\n').find((line) => line.startsWith('{"version"'))!) as unknown
  expect(problems({ ...Diagram.from(example), edges: [] })).toEqual([])
  expect(text.length).toBeLessThan(3500)
})

it('every kind is offered, under its group', async () => {
  const kinds = await designGuide(new Store('/none'), 'diagram', null)
  expect([...kinds.matchAll(/^- [\w ]+: (.+)$/gm)].flatMap(([, line]) => line!.split(', '))).toEqual(Group.all().flatMap((group) => Kind.all().filter((kind) => Kind.group(kind) === group)))
  expect(kinds).not.toContain('dkind.')
})

describe('the words for parts of hardware', () => {
  it('say the directions pins and ports have', () => {
    for (const dir of ['in', 'out', 'io', 'power', 'gnd', 'analog']) expect(linesToPins(`x ${dir}`)).toEqual([{ name: 'x', dir }])
    for (const dir of ['in', 'out', 'inout']) expect(linesToPorts(`x ${dir}`)).toEqual([{ name: 'x', dir }])
    expect(formatRules('hw-schematic')).toContain('dir in, out, io, power, gnd or analog')
    expect(formatRules('fpga-block')).toContain('dir in, out or inout')
  })

  it('say the scopes of frames, each with a look of its own', () => {
    const scopes: Partial<Record<Kind, string[]>> = { 'hw-schematic': ['board', 'power-domain', 'shield', 'subsystem'], 'fpga-block': ['subsystem', 'clock-domain'] }
    for (const [kind, list] of Object.entries(scopes) as [Kind, string[]][]) {
      for (const scope of list) {
        expect(formatRules(kind)).toContain(scope)
        const icons = iconsOf(draw(kind, [{ id: 'z', type: 'zone', label: 'Z', data: { scope } }]))
        expect(icons.length, scope).toBe(1)
        expect(icons, scope).not.toContain('layers')
      }
    }
  })
})

it('every role and category has an icon', () => {
  for (const role of ROLES) if (role !== 'model') expect(roleIcon(role), role).not.toBe(roleIcon('?'))
  for (const category of CATEGORIES) expect(categoryIcon(category), category).not.toBe(categoryIcon('?'))
})

it('crossings of clock domains are green with a synchroniser and red without', () => {
  const block = (id: string, clockDomain: string): Node => ({ id, type: 'ip', label: id, data: { clockDomain } })
  const signal = (id: string, target: string, cdc?: string): Diagram['edges'][number] => ({ id, source: 'a', target, type: 'signal', data: { cdc } })
  const d: Diagram = { ...Diagram.default(), kind: 'fpga-block', nodes: [block('a', 'x'), block('b', 'y'), block('c', 'y')], edges: [signal('safe', 'b', '2FF'), signal('open', 'c')] }
  const inks = build(arrangeAll(d), { t: (key) => key }).items.flatMap((i) => (i.kind === 'path' && i.stroke ? [i.stroke.paint.ink] : []))
  expect(inks).toEqual(expect.arrayContaining(['ok', 'danger']))
})
