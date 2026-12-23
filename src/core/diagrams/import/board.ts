import { isGroundNet, voltageOfNet } from '../hw'
import { Diagram, type Edge, type Node, type Pin } from '../model'
import { Ids } from './ids'
import { type PinDir, busOfNet, pinDir } from './part_names'
import type { Draft, Warning } from './types'

export interface PartInfo {
  label: string
  kind: string
  description?: string | null
  partNumber?: string | null
  package?: string | null
  /** What a regulator gives; null when not known. */
  voltage?: string | null
  /** The hierarchical sheet it is on, `Power/Charger`; empty for the root sheet. */
  sheet?: string
}

/** One end of a net: a pin of a part. */
export interface NetEnd {
  part: string
  pin: string
  /** The pin's number; null when it is not known, left out for a pin that has none (a whole peripheral). */
  number?: string | null
  /** Its electrical type in KiCad, which gives its direction unless `dir` does. */
  type?: string | null
  dir?: PinDir
  driver?: boolean
}

export interface NetInfo {
  bus?: string
  address?: string | null
  /** Of a supply; else taken from the net's name. */
  voltage?: string | null
}

interface Part {
  node: Node
  sheet: string
  pins: Map<string, Pin>
}

/** Parts that drive a net when no pin type says who does. */
const DRIVERS = new Set(['regulator', 'pmic', 'battery', 'mcu', 'soc', 'fpga'])

/**
 * Builds an `hw-schematic` drawing at block level: a net with two or more drawn parts becomes edges from what drives it to the others,
 * ground nets are only pins, and a frame goes around the parts of each hierarchical sheet when there are several.
 */
export class BoardDrawing {
  private parts = new Map<string, Part>()
  private edges: Edge[] = []
  private ids = new Ids()
  private nets = new Set<string>()
  /** Passive parts left out. */
  omitted = 0

  has(reference: string): boolean {
    return this.parts.has(reference)
  }

  get size(): number {
    return this.parts.size
  }

  part(reference: string, info: PartInfo): void {
    if (this.has(reference)) return
    const id = this.ids.make(reference, 'part')
    const data = { part: info.kind, partNumber: info.partNumber ?? null, package: info.package ?? null, ...(info.voltage === undefined ? {} : { voltage: info.voltage }) }
    const node: Node = { id, type: 'part', label: info.label, ...(info.description ? { description: info.description } : {}), data }
    this.parts.set(reference, { node, sheet: info.sheet ?? '', pins: new Map() })
  }

  /** Adds lines to what a part says of itself. */
  describe(reference: string, lines: readonly string[]): void {
    const { node } = this.parts.get(reference)!
    node.description = [node.description, ...lines].filter(Boolean).join('\n')
  }

  pinCount(reference: string): number {
    return this.parts.get(reference)?.pins.size ?? 0
  }

  /** Adds a pin, or replaces the one of that name. */
  pin(reference: string, pin: Pin): void {
    this.parts.get(reference)!.pins.set(pin.name, pin)
  }

  net(name: string, ends: readonly NetEnd[], info: NetInfo = {}): void {
    const on = ends.flatMap((end) => {
      const part = this.parts.get(end.part)
      const dir = end.dir ?? pinDir(end.type ?? null, name, end.pin)
      return part && dir ? [{ end, part, pin: this.pinOn(part, name, end, dir) }] : []
    })
    if (isGroundNet(name) || on.every((o) => o.part === on[0]!.part)) return

    const typed = (type: RegExp) => (o: (typeof on)[number]): boolean => type.test(o.end.type ?? '')
    const driver = on.find((o) => o.end.driver) ?? on.find(typed(/power_out/i)) ?? on.find(typed(/^output/i)) ?? on.find((o) => DRIVERS.has(o.part.node.data.part!)) ?? on[0]!
    const bus = info.bus ?? (on.some((o) => o.pin.dir === 'power') ? 'power' : busOfNet(name))
    const voltage = bus === 'power' ? { voltage: info.voltage ?? voltageOfNet(name) } : {}
    const address = info.address ? { address: info.address } : {}
    this.nets.add(name)
    const done = new Set([driver.part])
    for (const { part, pin } of on) {
      if (done.has(part)) continue
      done.add(part)
      this.edges.push({
        id: this.ids.make(`net-${name}-${part.node.id}`),
        source: driver.part.node.id,
        target: part.node.id,
        type: 'net',
        data: { net: name, bus, sourcePin: driver.pin.name, targetPin: pin.name, ...address, ...voltage },
      })
    }
  }

  /** The pin of an end; pins of one name on different nets are told apart by their numbers. */
  private pinOn(part: Part, net: string, { pin, number }: NetEnd, dir: PinDir): Pin {
    const same = part.pins.get(pin)
    const name = same && same.net !== net ? `${pin}#${number || '?'}` : pin
    let found = part.pins.get(name)
    if (!found) part.pins.set(name, (found = { name, ...(number === undefined ? {} : { number: number || null }), dir, net }))
    return found
  }

  finish(name: string, warnings: Warning[]): Draft {
    const parts = [...this.parts.values()]
    for (const { node, pins } of parts) if (pins.size) node.data.pins = [...pins.values()]
    return {
      diagram: { ...Diagram.default(), kind: 'hw-schematic', nodes: [...parts.map((p) => p.node), ...this.sheets(parts)], edges: this.edges, meta: { generatedBy: 'cosmo-editor' } },
      name,
      items: parts.length,
      links: this.nets.size,
      omitted: this.omitted,
      warnings,
    }
  }

  private sheets(parts: readonly Part[]): Node[] {
    const members = new Map<string, string[]>()
    for (const { sheet, node } of parts) {
      const known = members.get(sheet)
      if (known) known.push(node.id)
      else members.set(sheet, [node.id])
    }
    // Everything on one sheet needs no frame.
    if (members.size < 2) return []
    members.delete('')
    return [...members].map(([sheet, contains]) => ({
      id: this.ids.make(`sheet-${sheet}`),
      type: 'zone',
      label: sheet.split('/').at(-1)!,
      data: { contains, scope: 'subsystem' },
    }))
  }
}
