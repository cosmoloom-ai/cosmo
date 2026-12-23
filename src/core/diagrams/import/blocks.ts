import { Diagram, type Edge, type Node, type NodeData, type NumOrStr, type Port } from '../model'
import type { Dir } from './hdl_names'
import { Ids } from './ids'
import type { Draft, Labels } from './types'

export type WireType = 'signal' | 'clock' | 'reset'

/** One end of a connection: a port of a block. */
export interface PortRef {
  block: string
  port: string
}

export interface Wire {
  type: WireType
  from: PortRef
  to: PortRef
  net: string
  iface?: string | null
  width?: NumOrStr | null
  /** Clock wires: null when not known. */
  frequency?: string | null
  address?: string | null
  label?: string | null
}

export const wireType = (iface: string): WireType => (iface === 'clock' || iface === 'reset' ? iface : 'signal')

/** Builds an `fpga-block` drawing: blocks with ports, wires between them, frames around the blocks of each clock domain. */
export class BlockDrawing {
  private nodes = new Map<string, Node>()
  private ports = new Map<string, Map<string, Port>>()
  private edges: Edge[] = []
  private ids = new Ids()
  private io = new Map<'in' | 'out', string>()
  /** The clocks that go into each block. */
  private clocks = new Map<string, Set<string>>()
  private frequencies = new Map<string, string>()
  private frames: Node[] = []

  constructor(
    private name: string,
    private labels: Labels
  ) {}

  /** A block; its id. */
  block(name: string, data: NodeData, description?: string | null, label = name): string {
    const id = this.ids.make(name, 'b')
    this.nodes.set(id, { id, type: 'ip', label, ...(description ? { description } : {}), data })
    this.ports.set(id, new Map())
    return id
  }

  /** The block that stands for the design's inputs or outputs. */
  outside(side: 'in' | 'out'): string {
    let id = this.io.get(side)
    if (!id) {
      const label = `${this.name} · ${side === 'in' ? this.labels.inputs : this.labels.outputs}`
      this.io.set(side, (id = this.block(`top_${side}`, { ipType: 'io' }, null, label)))
    }
    return id
  }

  /** A port of a block; a second mention only adds a width that was missing. */
  port(block: string, name: string, dir: Dir, iface: string | null, width?: NumOrStr | null): void {
    const ports = this.ports.get(block)!
    const known = ports.get(name)
    if (known) {
      if (known.width == null && width !== undefined) known.width = width
      return
    }
    ports.set(name, { name, dir, ...(width !== undefined ? { width } : {}), ...(iface && iface !== 'native' ? { iface } : {}) })
  }

  portOf(ref: PortRef): Port | null {
    return this.ports.get(ref.block)?.get(ref.port) ?? null
  }

  /** `clock` drives `block`. */
  clocked(block: string, clock: string, frequency: string | null = null): void {
    const clocks = this.clocks.get(block)
    if (clocks) clocks.add(clock)
    else this.clocks.set(block, new Set([clock]))
    if (frequency && !this.frequencies.has(clock)) this.frequencies.set(clock, frequency)
  }

  wire(w: Wire): Edge {
    const clock = w.type === 'clock'
    const edge: Edge = {
      id: this.ids.make(`${w.type === 'signal' ? 's' : w.type}-${w.from.block}-${w.to.block}`),
      source: w.from.block,
      target: w.to.block,
      type: w.type,
      ...(w.label ? { label: w.label } : {}),
      data: {
        net: w.net,
        sourcePin: w.from.port,
        targetPin: w.to.port,
        ...(w.address ? { address: w.address } : {}),
        ...(w.type === 'signal' && w.iface && w.iface !== 'native' ? { iface: w.iface } : {}),
        ...(w.type === 'signal' && w.width !== undefined && w.width !== 1 ? { width: w.width } : {}),
        ...(clock ? { frequency: w.frequency ?? null, clockDomain: w.net } : {}),
      },
    }
    this.edges.push(edge)
    return edge
  }

  /** The id of a frame to add; frames can hold each other, so ids come first. */
  frameId(label: string): string {
    return this.ids.make(`hier-${label}`)
  }

  /** A frame around a part of the design. */
  frame(label: string, contains: string[], id: string): void {
    this.frames.push({ id, type: 'zone', label, data: { scope: 'subsystem', contains } })
  }

  finish(warnings: Draft['warnings'] = []): Draft {
    for (const [id, node] of this.nodes) node.data.ports = [...this.ports.get(id)!.values()]
    const domains = this.domains()
    const nodes = [...this.nodes.values()]
    const frames = this.frames.length || domains.size < 2 ? this.frames : [...domains].map(([clock, blocks]) => this.domainFrame(clock, blocks))
    return {
      diagram: { ...Diagram.default(), kind: 'fpga-block', nodes: [...nodes, ...frames], edges: this.edges, meta: { generatedBy: 'cosmo-editor' } },
      name: this.name,
      items: nodes.length - this.io.size,
      links: this.edges.length,
      omitted: 0,
      warnings,
    }
  }

  /** A block whose clock inputs all come from one clock is in its domain: the blocks of each clock. */
  private domains(): Map<string, string[]> {
    const outside = new Set(this.io.values())
    const domains = new Map<string, string[]>()
    for (const [id, node] of this.nodes) {
      const [clock, ...others] = this.clocks.get(id) ?? []
      if (!clock || others.length || node.data.ipType === 'clocking' || outside.has(id)) continue
      node.data.clockDomain = clock
      const blocks = domains.get(clock)
      if (blocks) blocks.push(id)
      else domains.set(clock, [id])
    }
    return domains
  }

  private domainFrame(clock: string, contains: string[]): Node {
    const data: NodeData = { contains, scope: 'clock-domain', clockDomain: clock, frequency: this.frequencies.get(clock) ?? null }
    return { id: this.ids.make(`cd-${clock}`), type: 'zone', label: clock, data }
  }
}
