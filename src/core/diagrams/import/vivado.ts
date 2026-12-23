import { Slices } from '../../util/slices'
import type { Edge } from '../model'
import { BlockDrawing, type WireType } from './blocks'
import { type Dir, blockKind, frequencyText, guessDir, isClock, isReset } from './hdl_names'
import { Joined } from './joined'
import { shownParams } from './params'
import { type Draft, type Labels, type Warning, warning } from './types'

type Json = Record<string, unknown>

const object = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {})
const text = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null)
/** Parameters are `{ "value": "64" }` or the value itself. */
const param = (owner: Json, name: string): string | null => {
  const p = object(owner.parameters)[name]
  return text(object(p).value) ?? text(p)
}
const positive = (v: string | null): number | null => (v !== null && Number(v) > 0 ? Number(v) : null)

const MAX_DEPTH = 32
const TOP = ''

interface Cell {
  path: string
  json: Json
  parent: string
  /** It holds other cells: a frame, not a block. */
  hierarchy: boolean
}

interface Net {
  name: string
  /** Hierarchies it is inside of. */
  depth: number
  bus: boolean
  /** Its pins, as `<cell path>/<pin>`. */
  pins: string[]
}

/** A pin of a block, or a port of the design seen from inside. */
interface End {
  cell: string
  port: string
  iface: string
  dir: Dir | null
  width: number | null
  frequency: string | null
  /** The file says which bus it is. */
  stated: boolean
}

/** Vivado IP Integrator designs (`.bd`) → a block diagram; null when the text is not one. */
export async function parseVivado(source: string, labels: Labels): Promise<Draft | null> {
  let design: Json
  try {
    design = object(object(JSON.parse(source.replace(/^\uFEFF/, ''))).design)
  } catch {
    return null
  }
  const { cells, nets } = readScopes(design)
  if (!cells.size) return null
  const warnings: Warning[] = []
  const drawing = new BlockDrawing(text(object(design.design_info).name) ?? 'design', labels)
  const blocks = addBlocks(drawing, cells, warnings)

  const joined = joinNets(nets)
  let unresolved = 0
  const slices = new Slices()
  /** The wires into each port of a block. */
  const into = new Map<string, Edge[]>()
  for (const net of joined) {
    const ends: End[] = []
    for (const pin of net.pins) {
      const slash = pin.lastIndexOf('/')
      const [path, port] = [pin.slice(0, slash), pin.slice(slash + 1)]
      const cell = cells.get(path)
      if (path === TOP) ends.push(outerEnd(design, port))
      else if (!cell) unresolved++
      else if (!cell.hierarchy) ends.push(innerEnd(cell, port))
    }
    for (const edge of drawNet(drawing, blocks, net, ends)) {
      const key = `${edge.target}/${edge.data.targetPin}`
      const wires = into.get(key)
      if (wires) wires.push(edge)
      else into.set(key, [edge])
    }
    if (slices.over()) await slices.pause()
  }
  addAddresses(design, blocks, into)
  addFrames(drawing, cells, blocks)
  if (unresolved) warnings.push(warning('unresolvedEnds', unresolved))
  return drawing.finish(warnings)
}

/** The cells and nets of the design and of the hierarchies in it. */
function readScopes(design: Json): { cells: Map<string, Cell>; nets: Net[] } {
  const cells = new Map<string, Cell>()
  const nets: Net[] = []
  const read = (scope: Json, prefix: string, depth: number): void => {
    const within = (pin: string): string => (prefix || !pin.includes('/') ? `${prefix}/${pin}` : pin)
    for (const [kind, field, bus] of [['interface_nets', 'interface_ports', true], ['nets', 'ports', false]] as const) {
      for (const [name, net] of Object.entries(object(scope[kind]))) {
        const pins = object(net)[field]
        if (Array.isArray(pins)) nets.push({ name, depth, bus, pins: pins.filter((p) => typeof p === 'string').map(within) })
      }
    }
    for (const [name, raw] of Object.entries(object(scope.components))) {
      const json = object(raw)
      const path = prefix ? `${prefix}/${name}` : name
      const hierarchy = Object.keys(object(json.components)).length > 0
      cells.set(path, { path, json, parent: prefix, hierarchy })
      if (hierarchy && depth < MAX_DEPTH) read(json, path, depth + 1)
    }
  }
  read(design, TOP, 0)
  return { cells, nets }
}

/** Nets that meet at a pin of a hierarchy are one net, named as its outermost part. */
function joinNets(nets: readonly Net[]): Net[] {
  const pins = new Joined()
  for (const net of nets) for (const pin of net.pins) pins.join(pins.number(pin), pins.number(net.pins[0]!))
  const joined = new Map<number, Net & { set: Set<string> }>()
  for (const net of nets) {
    if (!net.pins.length) continue
    const key = pins.root(pins.number(net.pins[0]!))
    const known = joined.get(key)
    if (!known) joined.set(key, { ...net, set: new Set(net.pins) })
    else {
      net.pins.forEach((p) => known.set.add(p))
      if (net.depth < known.depth) Object.assign(known, { name: net.name, depth: net.depth })
    }
  }
  return [...joined.values()].map(({ set, ...net }) => ({ ...net, pins: [...set] }))
}

function addBlocks(drawing: BlockDrawing, cells: Map<string, Cell>, warnings: Warning[]): Map<string, string> {
  const blocks = new Map<string, string>()
  for (const { path, json, hierarchy } of cells.values()) {
    if (hierarchy) continue
    // vendor:library:name:version
    const vlnv = text(json.vlnv)
    const [, library, ip] = vlnv?.split(':') ?? []
    const params = Object.keys(object(json.parameters))
      .sort()
      .map((name) => [name, param(json, name)] as const)
      .filter((p): p is readonly [string, string] => p[1] !== null)
    const ipType = library === 'module_ref' ? 'module' : library === 'hls' ? 'hls' : (blockKind(ip || path) ?? 'ip')
    blocks.set(path, drawing.block(path, { ipType, vendorIp: ip || null, params: shownParams(path, params, warnings) }, vlnv))
  }
  return blocks
}

// ---- pins ------------------------------------------------------------------

/** The bus of an interface pin, from its definition, else from its name. */
function busOf(pin: Json, name: string): string {
  const definition = definitionOf(pin)?.toLowerCase()
  if (!definition) return /axis/i.test(name) ? 'AXI4-Stream' : /axi_?lite|axil/i.test(name) ? 'AXI4-Lite' : /axi/i.test(name) ? 'AXI4' : /apb/i.test(name) ? 'APB' : 'native'
  if (definition.includes(':axis:')) return 'AXI4-Stream'
  if (definition.includes(':aximm:')) return /lite/i.test(param(pin, 'PROTOCOL') ?? name) ? 'AXI4-Lite' : 'AXI4'
  if (/avalon_st/.test(definition)) return 'Avalon-ST'
  if (definition.includes('avalon')) return 'Avalon-MM'
  if (definition.includes(':apb:')) return 'APB'
  return definition.includes(':clock:') ? 'clock' : definition.includes(':reset:') ? 'reset' : 'native'
}

const definitionOf = (pin: Json): string | null => text(pin.vlnv_bus_definition) ?? text(pin.vlnv)

const typeOf = (port: Json): string | null => (port.type === 'clk' ? 'clock' : port.type === 'rst' ? 'reset' : null)

const FLOW: Record<string, Dir> = { I: 'in', O: 'out', IO: 'inout' }

function bits(port: Json): number | null {
  const [left, right] = [text(port.left), text(port.right)]
  return left === null || right === null ? null : Math.abs(Number(left) - Number(right)) + 1 || null
}

function outerEnd(design: Json, name: string): End {
  const bus = object(object(design.interface_ports)[name])
  const port = object(object(design.ports)[name])
  const isBus = Object.hasOwn(object(design.interface_ports), name)
  // Seen from inside, an input of the design is what drives.
  const mode = text(bus.mode)?.toLowerCase()
  const dir = isBus ? (mode === 'slave' ? 'out' : mode === 'master' ? 'in' : 'inout') : port.direction === 'I' ? 'out' : port.direction === 'O' ? 'in' : 'inout'
  const hz = positive(param(port, 'FREQ_HZ') ?? param(bus, 'FREQ_HZ'))
  return { cell: TOP, port: name, iface: isBus ? busOf(bus, name) : (typeOf(port) ?? 'native'), dir, width: bits(port), frequency: frequencyText(hz), stated: isBus }
}

function innerEnd(cell: Cell, name: string): End {
  const bus = object(object(cell.json.interface_ports)[name])
  const port = object(object(cell.json.ports)[name])
  const mode = text(bus.mode)?.toLowerCase() ?? null
  const stated = definitionOf(bus) !== null
  const byName = mode || stated ? null : isClock(name) ? 'clock' : isReset(name) ? 'reset' : null
  const dir = mode ? (mode.includes('master') ? 'out' : mode.includes('slave') ? 'in' : null) : (FLOW[String(port.direction)] ?? guessDir(name))
  const bytes = positive(param(bus, 'TDATA_NUM_BYTES'))
  const width = bytes ? bytes * 8 : (positive(param(bus, 'DATA_WIDTH')) ?? bits(port))
  const hz = positive(param(port, 'FREQ_HZ') ?? param(bus, 'FREQ_HZ')) ?? configuredHz(cell.json, name)
  return { cell: cell.path, port: name, iface: typeOf(port) ?? byName ?? busOf(bus, name), dir, width, frequency: frequencyText(hz), stated }
}

/** What the clocking wizard and the processor systems of Zynq are set to give on an output. */
function configuredHz(cell: Json, port: string): number | null {
  const [, output, n] = /^(clk_out|fclk_clk|pl_clk)(\d+)$/i.exec(port) ?? []
  if (!output) return null
  const names: Record<string, string> = { clk_out: `CLKOUT${n}_REQUESTED_OUT_FREQ`, fclk_clk: `PCW_FPGA${n}_PERIPHERAL_FREQMHZ`, pl_clk: `PSU__CRL_APB__PL${n}_REF_CTRL__FREQMHZ` }
  const name = names[output.toLowerCase()]!
  const mhz = positive(param(cell, name) ?? param(cell, `CONFIG.${name}`))
  return mhz && mhz * 1e6
}

// ---- wires -----------------------------------------------------------------

/** Wires from what drives a net to its other ends. */
function drawNet(drawing: BlockDrawing, blocks: Map<string, string>, net: Net, ends: readonly End[]): Edge[] {
  if (ends.length < 2) {
    for (const e of ends) if (e.cell !== TOP) drawing.port(blocks.get(e.cell)!, e.port, e.dir ?? 'inout', e.iface)
    return []
  }
  const on = (iface: string): boolean => ends.some((e) => e.iface === iface)
  const type: WireType = on('clock') || (!net.bus && isClock(net.name)) ? 'clock' : on('reset') || (!net.bus && isReset(net.name)) ? 'reset' : 'signal'
  const iface = type !== 'signal' ? type : net.bus ? netBus(ends) : null
  const width = type === 'signal' ? ends.find((e) => e.width !== null)?.width : undefined
  const frequency = ends.find((e) => e.frequency)?.frequency
  const driver = ends.find((e) => e.dir === 'out') ?? ends.find((e) => e.dir === 'inout') ?? ends[0]!
  const from = { block: driver.cell === TOP ? drawing.outside('in') : blocks.get(driver.cell)!, port: driver.port }
  drawing.port(from.block, from.port, driver.cell === TOP ? 'out' : (driver.dir ?? 'out'), iface, width)

  const edges: Edge[] = []
  for (const end of ends) {
    if (end === driver) continue
    const to = { block: end.cell === TOP ? drawing.outside('out') : blocks.get(end.cell)!, port: end.port }
    if (to.block === from.block) continue
    // Two outputs on one net: this one can only be read as going both ways.
    drawing.port(to.block, to.port, end.cell === TOP ? 'in' : end.dir === 'out' ? 'inout' : (end.dir ?? 'in'), iface, width)
    if (type === 'clock') drawing.clocked(to.block, net.name, frequency)
    edges.push(drawing.wire({ type, from, to, net: net.name, iface, width, frequency }))
  }
  return edges
}

/** The bus of a net: what an end states goes before what a name suggests, AXI4-Lite before the AXI4 it is a part of. */
function netBus(ends: readonly End[]): string | null {
  const buses = ends.filter((e) => e.iface !== 'native')
  const stated = buses.filter((e) => e.stated).map((e) => e.iface)
  if (stated.includes('AXI4-Lite') && stated.every((f) => f.startsWith('AXI4') && f !== 'AXI4-Stream')) return 'AXI4-Lite'
  return stated[0] ?? buses[0]?.iface ?? null
}

/** `0x40400000 (64K)` on the wires into the slave each address segment is for. */
function addAddresses(design: Json, blocks: Map<string, string>, into: Map<string, Edge[]>): void {
  for (const master of Object.values(object(design.addressing))) {
    for (const space of Object.values(object(object(master).address_spaces))) {
      for (const segment of Object.values(object(object(space).segments))) {
        const { address_block, offset, range } = object(segment)
        // /<cell path>/<interface>/<block>
        const path = text(address_block)?.replace(/^\/+/, '').split('/') ?? []
        const block = blocks.get(path.slice(0, -2).join('/'))
        const at = text(offset)
        if (!block || at === null) continue
        for (const edge of into.get(`${block}/${path.at(-2)}`) ?? []) edge.data.address ??= text(range) === null ? at : `${at} (${text(range)})`
      }
    }
  }
}

/** A frame per hierarchy around what is directly in it. */
function addFrames(drawing: BlockDrawing, cells: Map<string, Cell>, blocks: Map<string, string>): void {
  const frames = new Map([...cells.values()].filter((c) => c.hierarchy).map((c) => [c.path, { id: drawing.frameId(c.path), contains: [] as string[] }]))
  for (const { path, parent } of cells.values()) frames.get(parent)?.contains.push(frames.get(path)?.id ?? blocks.get(path)!)
  for (const [path, { id, contains }] of frames) drawing.frame(path, contains, id)
}
