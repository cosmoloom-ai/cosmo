import { Slices } from '../../util/slices'
import type { NumOrStr, Port } from '../model'
import { BlockDrawing, type Wire, type WireType } from './blocks'
import { type Dir, type PortGroup, blockKind, isBus, isClock, isReset, portGroup } from './hdl_names'
import type { Draft, Labels } from './types'

/** Bits, the name of the parameter that says them, or null when not known. */
export type Width = NumOrStr | null

export interface RawPort {
  name: string
  dir: Dir | null
  width: Width
}

/** What one port of an instance is connected to. */
export interface Connection {
  port: RawPort
  signals: string[]
  /** Set when it is one whole signal, not an expression or a part. */
  whole: string | null
}

export interface Instance {
  type: string
  name: string
  /** Its module (entity) is in the text too. */
  defined: boolean
  params: Record<string, unknown>
  connections: Connection[]
}

/** The top level of a Verilog or VHDL text. */
export interface Design {
  name: string
  ports: RawPort[]
  /** The width of each signal it declares. */
  widths: Map<string, Width>
  instances: Instance[]
}

interface End {
  block: string
  group: PortGroup
  dir: Dir | null
}

/** Draws each instance as a block and the signals between them as wires, the signals of one bus interface as a single wire. */
export async function drawDesign(design: Design, labels: Labels): Promise<Draft> {
  const drawing = new BlockDrawing(design.name, labels)
  const slices = new Slices()
  const nets = new Map<string, End[]>()
  const groupOf = remember(portGroup)

  const connect = (net: string, end: End): void => {
    const ends = nets.get(net)
    if (ends) ends.push(end)
    else nets.set(net, [end])
    if (end.group.iface === 'clock' && end.dir !== 'out') drawing.clocked(end.block, net)
  }
  const addPorts = (block: string, ports: RawPort[]): void => {
    for (const p of groupPorts(ports, groupOf)) drawing.port(block, p.name, p.dir as Dir, p.iface ?? null, p.width)
  }

  for (const instance of design.instances) {
    const block = addInstance(drawing, instance)
    addPorts(block, instance.connections.map(({ port, whole }) => ({ ...port, width: port.width ?? design.widths.get(whole ?? '') ?? null })))
    for (const { port, signals } of instance.connections) {
      const group = groupOf(port.name)
      for (const signal of signals) connect(signal, { block, group, dir: port.dir })
    }
    if (slices.over()) await slices.pause()
  }

  for (const side of ['in', 'out'] as const) {
    // Seen from inside: what comes into the design goes out of the block that stands for its inputs.
    const ports = design.ports.filter((p) => (p.dir === 'in') === (side === 'in')).map((p): RawPort => ({ ...p, dir: p.dir === 'inout' ? 'inout' : side === 'in' ? 'out' : 'in' }))
    if (!ports.length) continue
    const block = drawing.outside(side)
    addPorts(block, ports)
    for (const p of ports) connect(p.name, { block, group: groupOf(p.name), dir: p.dir })
  }

  const drawn = new Set<string>()
  for (const [net, ends] of nets) {
    for (const wire of wiresOf(net, ends, drawing, design.widths, groupOf)) {
      const key = [wire.type, wire.from.block, wire.from.port, wire.to.block, wire.to.port].join('|')
      if (drawn.has(key)) continue
      drawn.add(key)
      drawing.wire(wire)
    }
    if (slices.over()) await slices.pause()
  }
  return drawing.finish()
}

function addInstance(drawing: BlockDrawing, { type, name, defined, params }: Instance): string {
  const ipType = blockKind(type) ?? (defined ? 'module' : 'ip')
  return drawing.block(name, { ipType, ...(defined ? {} : { vendorIp: type }), ...(Object.keys(params).length ? { params } : {}) }, defined ? type : null)
}

/** The wires from what drives a net to the other blocks on it. */
function* wiresOf(net: string, ends: End[], drawing: BlockDrawing, widths: Map<string, Width>, groupOf: (name: string) => PortGroup): Generator<Wire> {
  if (ends.every((e) => e.block === ends[0]!.block)) return
  const type = netType(net, ends)
  const portOf = (e: End): Port | null => drawing.portOf({ block: e.block, port: e.group.name })
  const driver =
    // On a bus the master drives, whichever way this one signal of it goes.
    (ends.every((e) => isBus(e.group.iface)) && ends.find((e) => portOf(e)?.dir === 'out')) || ends.find((e) => e.dir === 'out') || ends.find((e) => e.dir === 'inout') || ends[0]!
  const port = portOf(driver)
  for (const end of ends) {
    if (end.block === driver.block) continue
    const bus = isBus(driver.group.iface) && driver.group.iface === end.group.iface
    const busName = groupOf(net).name
    yield {
      type,
      from: { block: driver.block, port: driver.group.name },
      to: { block: end.block, port: end.group.name },
      net: !bus ? net : busName !== net ? busName : driver.group.name,
      iface: bus ? (port?.iface ?? null) : null,
      width: bus || !widths.has(net) ? port?.width : widths.get(net),
    }
  }
}

function netType(net: string, ends: End[]): WireType {
  const on = (iface: string): boolean => ends.some((e) => e.group.iface === iface)
  if (on('clock') || isClock(net)) return 'clock'
  return on('reset') || isReset(net) ? 'reset' : 'signal'
}

/** Signals of a bus that say how wide it is, and which side is the master. */
const DATA = /(tdata|wdata|rdata|pwdata|prdata|writedata|readdata|_dat(_[io])?|_data)$/i
const FROM_MASTER = /(tvalid|awvalid|arvalid|psel|cyc|stb|_valid|_read|_write)$/i
/** Signals that full AXI4 has and AXI4-Lite does not. */
const BURST = /(aw|ar|w|r|b)(len|size|burst|last|id)$/i

/** The ports of a block, the signals of each bus interface as one port. */
function groupPorts(ports: readonly RawPort[], groupOf: (name: string) => PortGroup): Port[] {
  const groups = new Map<string, { port: Port; sure: boolean; burst: boolean }>()
  for (const { name, dir, width } of ports) {
    const { iface, name: group } = groupOf(name)
    const plain = !isBus(iface)
    const sure = dir !== null && (plain || FROM_MASTER.test(name))
    const known = groups.get(group)
    const g = known ?? { port: { name: group, dir: dir ?? 'inout', ...(iface === 'native' ? {} : { iface }) }, sure, burst: false }
    if (!known) groups.set(group, g)
    else if (sure && !g.sure) [g.port.dir, g.sure] = [dir, true]
    if (g.port.width === undefined && (plain || DATA.test(name))) g.port.width = width
    g.burst ||= BURST.test(name)
  }
  return [...groups.values()].map(({ port, burst }) => (port.iface === 'AXI4' && !burst ? { ...port, iface: 'AXI4-Lite' } : port))
}

/** The same names come back on every instance. */
function remember<T>(find: (name: string) => T): (name: string) => T {
  const known = new Map<string, T>()
  return (name) => {
    let value = known.get(name)
    if (value === undefined) known.set(name, (value = find(name)))
    return value
  }
}
