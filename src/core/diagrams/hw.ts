/**
 * Hardware diagrams: an embedded board's schematic (`hw-schematic`) and an FPGA design's block diagram (`fpga-block`). Pins and ports
 * as inspector text, the pins as drawn, edge labels, nets, clock domains and their crossings.
 */

import type { Side } from './geometry'
import { ancestors, parentMap } from './graph'
import type { Diagram, Edge, Node, NumOrStr, Pin, Port } from './model'
import type { Ink } from './scene/types'

export const PART_KINDS: readonly string[] = [
  'mcu', 'soc', 'fpga', 'sensor', 'actuator', 'regulator', 'pmic', 'battery', 'connector', 'crystal', 'memory', 'transceiver', 'protection', 'passive', 'debug', 'display', 'other',
]
export const IP_TYPES: readonly string[] = ['module', 'ip', 'hls', 'processor', 'memory', 'clocking', 'io', 'interconnect', 'dma', 'other']
export const IFACES: readonly string[] = ['AXI4', 'AXI4-Lite', 'AXI4-Stream', 'Avalon-MM', 'Avalon-ST', 'Wishbone', 'APB', 'native', 'clock', 'reset']
export const BUSES: readonly string[] = ['I2C', 'SPI', 'UART', 'CAN', 'USB', 'I2S', 'SDIO', 'Ethernet', 'GPIO', 'ADC', 'PWM', 'SWD/JTAG', 'clock', 'RF', 'power', 'other']

const PIN_DIRS = new Set(['in', 'out', 'io', 'power', 'gnd', 'analog'])
const PORT_DIRS = new Set(['in', 'out', 'inout'])

// ---- pins and ports as inspector text --------------------------------------

/** `PB7 io #43 I2C1_SDA` per pin. */
export const pinsToLines = (pins: readonly Pin[]): string =>
  pins
    .map((p) => [p.name, p.dir, p.number === null ? '#?' : p.number && `#${p.number}`, p.net].filter(Boolean).join(' '))
    .join('\n')

/** The words of each line; the second one is the direction when it is one of `dirs`. */
function* wordLines(text: string, dirs: ReadonlySet<string>): Generator<{ name: string; dir: string | null; rest: string[] }> {
  for (const line of text.split('\n')) {
    const [name, ...rest] = line.trim().split(/\s+/)
    if (!name) continue
    const dir = rest[0]?.toLowerCase()
    yield dir && dirs.has(dir) ? { name, dir, rest: rest.slice(1) } : { name, dir: null, rest }
  }
}

export function linesToPins(text: string): Pin[] | null {
  const pins: Pin[] = []
  for (const { name, dir, rest } of wordLines(text, PIN_DIRS)) {
    const pin: Pin = { name, dir: dir ?? 'io' }
    for (const word of rest) {
      if (word.startsWith('#')) pin.number = word === '#' || word === '#?' ? null : word.slice(1)
      else pin.net ??= word
    }
    pins.push(pin)
  }
  return pins.length ? pins : null
}

/** `s_axis in 64 AXI4-Stream clk=aclk rst=aresetn` per port. */
export const portsToLines = (ports: readonly Port[]): string =>
  ports
    .map((p) => {
      const width = p.width === null ? 'w=?' : typeof p.width === 'string' ? `w=${p.width}` : p.width?.toString()
      return [p.name, p.dir, width, p.iface, p.clock && `clk=${p.clock}`, p.reset && `rst=${p.reset}`].filter(Boolean).join(' ')
    })
    .join('\n')

export function linesToPorts(text: string): Port[] | null {
  const ports: Port[] = []
  for (const { name, dir, rest } of wordLines(text, PORT_DIRS)) {
    const port: Port = { name, dir: dir ?? 'in' }
    for (const word of rest) {
      const [, key, value = ''] = /^(w|clk|rst)=(.*)$/i.exec(word) ?? []
      if (/^\d+$/.test(word)) port.width = Number(word)
      else if (key?.toLowerCase() === 'w') port.width = value === '?' ? null : /^\d+$/.test(value) ? Number(value) : value
      else if (key?.toLowerCase() === 'clk') port.clock = value || null
      else if (key) port.reset = value || null
      else port.iface = IFACES.find((f) => f.toLowerCase() === word.toLowerCase()) ?? port.iface
    }
    ports.push(port)
  }
  return ports.length ? ports : null
}

/** Pin (port) names of a node, for the edge inspector. */
export const pinNames = (n: Node): string[] => ((n.type === 'part' ? n.data.pins : n.type === 'ip' ? n.data.ports : null) ?? []).map((p) => p.name)

// ---- the pins of a box -----------------------------------------------------

/** One pin (port) as drawn: its side and where the stub meets the box edge, from the box's top left corner. */
export interface PinSpot {
  name: string
  side: Side
  x: number
  y: number
  text: string
  dir: string
  iface: string | null
}

export interface PinBox {
  w: number
  h: number
  /** Height of the header. */
  head: number
  pins: PinSpot[]
}

/** Length of the line a pin sticks out of its box. */
export const PIN_STUB = 10
const PIN_ROW = 16
const PAD = 6
const CHAR = 6.1

/** `[63:0]` for 64 bits, `[DATA_W-1:0]` for a parameter, nothing for one bit or unknown. */
function widthText(width: NumOrStr | null | undefined): string {
  if (typeof width === 'number') return width > 1 ? `[${width - 1}:0]` : ''
  const name = width?.trim()
  if (!name) return ''
  return name.startsWith('[') && name.endsWith(']') ? name : `[${name}-1:0]`
}

/** Second header line: part number · package · voltage, or vendor IP · clock. */
export function subLine(n: Node): string {
  const { partNumber, package: pack, voltage, vendorIp, clockDomain } = n.data
  return (n.type === 'part' ? [partNumber, pack, voltage] : [vendorIp, clockDomain && `clk ${clockDomain}`]).filter(Boolean).join(' · ')
}

/** Supplies on top, grounds below, inputs left, outputs right; the rest goes to the side with fewer pins. */
function partSpots(pins: readonly Pin[]): PinSpot[] {
  let balance = 0 // right minus left
  return pins.map((p) => {
    const side = p.dir === 'power' ? 't' : p.dir === 'gnd' ? 'b' : p.dir === 'in' || p.dir === 'analog' ? 'l' : p.dir === 'out' || balance <= 0 ? 'r' : 'l'
    if (side === 'r') balance++
    if (side === 'l') balance--
    const text = !p.number || side === 't' || side === 'b' ? p.name : side === 'l' ? `${p.number} ${p.name}` : `${p.name} ${p.number}`
    return { name: p.name, side, x: 0, y: 0, text, dir: p.dir, iface: null }
  })
}

/** Inputs, slaves, clocks and resets left; outputs and masters right. */
function portSpots(ports: readonly Port[]): PinSpot[] {
  let balance = 0
  return ports.map((p) => {
    const control = p.iface === 'clock' || p.iface === 'reset'
    const side = p.dir === 'out' ? 'r' : control || p.dir === 'in' || balance > 0 ? 'l' : 'r'
    balance += side === 'r' ? 1 : -1
    const bus = control || p.iface === 'native' ? null : p.iface === 'AXI4-Stream' ? 'AXIS' : p.iface
    return { name: p.name, side, x: 0, y: 0, text: [p.name, bus, widthText(p.width)].filter(Boolean).join(' '), dir: p.dir, iface: p.iface ?? null }
  })
}

/** The drawn box of a `part` or an `ip` block: its size and its pins. */
export function pinBox(n: Node): PinBox {
  const d = n.data
  const spots = n.type === 'part' ? partSpots(d.pins ?? []) : portSpots(d.ports ?? [])
  const on = { l: [] as PinSpot[], r: [] as PinSpot[], t: [] as PinSpot[], b: [] as PinSpot[] }
  for (const p of spots) on[p.side].push(p)
  const longest = (side: Side): number => Math.max(0, ...on[side].map((p) => p.text.length))

  const sub = subLine(n)
  const head = 30 + (sub ? 16 : 0)
  const title = Math.min(360, Math.max(198 + CHAR * n.label.length, 24 + CHAR * sub.length))
  const sides = 28 + CHAR * (longest('l') + longest('r')) + (on.l.length && on.r.length ? 24 : 0)
  const edges = 40 * Math.max(on.t.length, on.b.length) + 20
  const w = Math.round(Math.min(380, Math.max(200, title, sides, edges)))

  const rows = Math.max(on.l.length, on.r.length)
  const body = rows ? 2 * PAD + rows * PIN_ROW : n.description ? 12 + 16 * Math.min(3, Math.ceil((n.description.length * CHAR) / (w - 20))) : 8
  const badges = d.security?.length || d.standards?.length || d.code?.length ? 26 : 0
  const h = head + body + badges

  for (const side of ['l', 'r'] as const) {
    on[side].forEach((p, i) => {
      p.x = side === 'l' ? 0 : w
      p.y = head + PAD + (i + 0.5) * PIN_ROW
    })
  }
  for (const side of ['t', 'b'] as const) {
    on[side].forEach((p, i) => {
      p.x = Math.round((w * (i + 1)) / (on[side].length + 1))
      p.y = side === 't' ? 0 : h
    })
  }
  return { w, h, head, pins: [...on.l, ...on.r, ...on.t, ...on.b] }
}

// ---- edges and nets --------------------------------------------------------

/** `I2C1 @0x48`, `+3V3 3.3 V`, `AXI4-Stream m_axis [63:0]`, `clk_100 100 MHz`; null when there is nothing to say. */
export function hwEdgeText(e: Edge): string | null {
  if (e.label) return e.label
  const d = e.data
  const address = d.address && `@${d.address}`
  let parts: (string | null | undefined)[]
  if (e.type === 'net') {
    const named = d.bus && d.net?.toUpperCase().includes(d.bus.split('/')[0]!.toUpperCase())
    parts = [named || d.bus === 'other' || d.bus === 'power' ? null : d.bus, d.net, address, d.voltage]
  } else if (e.type === 'signal') {
    parts = [d.iface === 'native' ? null : d.iface, d.net, widthText(d.width), address]
  } else if (e.type === 'clock') {
    parts = [d.net ?? d.clockDomain, d.frequency]
  } else {
    parts = [d.net]
  }
  return parts.filter(Boolean).join(' ') || null
}

/** A net name that is a ground. */
export const isGroundNet = (name: string): boolean => /^[/+-]*([adp]?gnd|gnd[ad]|vss|0v|earth|chassis)(?![a-z0-9_])/i.test(name)

/** A supply rail name: +3V3, 3V3, VCC, VDD, VBUS, VBAT, VIN, +5V, 1V8, 3.3V … */
export function isPowerNet(name: string): boolean {
  const net = name.replace(/^\/+/, '')
  return /^\+*(\d+v\d*|\d+\.\d+v)$/i.test(net) || /^(vcc|vdd|vbus|vbat|vin|vsys|vio|vref|vaa|vcore|vout)\w*$/i.test(net) || /^\+\w+$/.test(net)
}

/** `3.3 V` from `+3V3`, `3V3`, `3.3V`; null when the name does not say. */
export function voltageOfNet(name: string): string | null {
  const [, whole, short, long] = /^\/*\+*(\d+)(?:v(\d*)|\.(\d+)v)$/i.exec(name) ?? []
  const decimals = short || long
  return whole ? `${whole}${decimals ? `.${decimals}` : ''} V` : null
}

/** An interrupt line (drawn back to the processor, never a step of the data path). */
export const isInterruptEdge = (e: Edge): boolean =>
  [e.label, e.data.net, e.data.sourcePin, e.data.targetPin].some((name) => name != null && /irq|interrupt|(^|[^a-z0-9])n?int\d*($|[^a-z0-9])/i.test(name))

const BUS_INKS: Record<string, Ink> = {
  power: 'danger',
  I2C: 'blue',
  SPI: 'orange',
  UART: 'ok',
  CAN: 'warn',
  USB: 'accent',
  Ethernet: 'accent',
  I2S: 'violet',
  SDIO: 'violet',
  RF: 'violet',
  'SWD/JTAG': 'fg3',
  clock: 'fg3',
}

/** Colour of a net by its bus; ground is the text colour. */
export const busInk = (bus: string | null | undefined, net: string | null | undefined): Ink => (net && isGroundNet(net) ? 'fg2' : (BUS_INKS[bus ?? ''] ?? 'edge'))

const DOMAIN_INKS: readonly Ink[] = ['blue', 'orange', 'accent', 'warn', 'ok', 'violet']

/** Colour of a clock domain (frame border, clock edges), the same for a name everywhere. */
export function domainInk(name: string | null | undefined): Ink {
  if (name == null) return 'fg3'
  let h = 0
  for (const c of name) h = (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0
  return DOMAIN_INKS[h % DOMAIN_INKS.length]!
}

interface PartLook {
  ink: Ink
  icon: string
}

const PARTS: Record<string, PartLook> = {
  mcu: { ink: 'accent', icon: 'cpu' },
  soc: { ink: 'accent', icon: 'microchip' },
  fpga: { ink: 'accent', icon: 'grid-3x3' },
  sensor: { ink: 'blue', icon: 'gauge' },
  actuator: { ink: 'ok', icon: 'cog' },
  regulator: { ink: 'danger', icon: 'zap' },
  pmic: { ink: 'danger', icon: 'zap' },
  battery: { ink: 'danger', icon: 'battery-full' },
  connector: { ink: 'ok', icon: 'plug' },
  crystal: { ink: 'warn', icon: 'audio-waveform' },
  memory: { ink: 'orange', icon: 'memory-stick' },
  transceiver: { ink: 'blue', icon: 'radio-tower' },
  protection: { ink: 'danger', icon: 'shield-half' },
  passive: { ink: 'fg2', icon: 'minus' },
  debug: { ink: 'fg2', icon: 'bug' },
  display: { ink: 'fg2', icon: 'monitor' },
  // blocks of an FPGA design
  ip: { ink: 'fg2', icon: 'package' },
  hls: { ink: 'orange', icon: 'square-function' },
  processor: { ink: 'accent', icon: 'cpu' },
  clocking: { ink: 'warn', icon: 'clock' },
  io: { ink: 'ok', icon: 'arrow-left-right' },
  interconnect: { ink: 'blue', icon: 'network' },
  dma: { ink: 'blue', icon: 'cable' },
}

/** Colour and icon of a part or block by its kind: power red, clocking amber, compute in the accent. */
export const partLook = (kind: string): PartLook => (Object.hasOwn(PARTS, kind) ? PARTS[kind]! : { ink: 'fg2', icon: 'box' })

// ---- clock domains (fpga-block) --------------------------------------------

export interface Crossing {
  from: string
  to: string
  /** How it is synchronised; null when nothing says so. */
  sync: string | null
}

/** Clock-domain crossings by edge id: signals between nodes of two different known domains. */
export function cdcCrossings(d: Diagram): Map<string, Crossing> {
  const out = new Map<string, Crossing>()
  if (d.kind !== 'fpga-block') return out
  const byId = new Map(d.nodes.map((n) => [n.id, n]))
  const parents = parentMap(d)
  // a node's own domain, else that of the nearest frame holding it
  const domain = (id: string): string | null | undefined => [id, ...ancestors(parents, id)].map((x) => byId.get(x)?.data.clockDomain).find(Boolean)
  for (const e of d.edges) {
    if (e.type !== 'signal') continue
    const from = domain(e.source)
    const to = domain(e.target)
    if (from && to && from !== to) out.set(e.id, { from, to, sync: e.data.cdc?.trim() || null })
  }
  return out
}
