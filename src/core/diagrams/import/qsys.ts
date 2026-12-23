import { BlockDrawing, type PortRef, wireType } from './blocks'
import { type Dir, blockKind, frequencyText } from './hdl_names'
import { shownParams } from './params'
import { type Draft, type Labels, type Warning, warning } from './types'
import { type Element, readXml } from './xml'

/** Quartus Platform Designer systems (`.qsys`) → a block diagram; null when the text holds no enabled module. */
export async function parseQsys(text: string, labels: Labels): Promise<Draft | null> {
  const found = { system: [] as Element[], module: [] as Element[], connection: [] as Element[], interface: [] as Element[] }
  const balanced = await readXml(text, (element) => {
    if (Object.hasOwn(found, element.tag)) found[element.tag as keyof typeof found].push(element)
  })
  const modules = new Map(found.module.filter((m) => m.attributes.has('name') && !/^(0|false)$/.test(m.attributes.get('enabled') ?? '')).map((m) => [m.attributes.get('name')!, m]))
  if (!modules.size) return null
  // Elements come as they close, so the outermost system is the last.
  const system = new System(found.system.at(-1)?.attributes.get('name') ?? 'system', modules, labels)
  if (!balanced) system.warnings.unshift(warning('unbalanced'))
  found.connection.forEach((c) => system.connect(c))
  found.interface.forEach((i) => system.export(i))
  return system.finish()
}

/** The interface of a connection kind. */
function ifaceOf(kind: string): string {
  if (kind === 'avalon') return 'Avalon-MM'
  if (kind === 'avalon_streaming') return 'Avalon-ST'
  if (kind === 'axi4lite') return 'AXI4-Lite'
  if (kind.startsWith('axi')) return 'AXI4'
  return kind === 'clock' || kind === 'reset' ? kind : 'native'
}

class System {
  readonly warnings: Warning[] = []
  private drawing: BlockDrawing
  /** Module name → id of its block. */
  private blocks = new Map<string, string>()
  private unresolved = 0

  constructor(
    name: string,
    private modules: Map<string, Element>,
    labels: Labels
  ) {
    this.drawing = new BlockDrawing(name, labels)
    for (const [module, { attributes, params }] of modules) {
      const kind = attributes.get('kind') || null
      const version = attributes.get('version')
      const data = { ipType: blockKind(kind ?? module) ?? 'ip', vendorIp: kind, params: shownParams(module, [...params], this.warnings) }
      this.blocks.set(module, this.drawing.block(module, data, kind && (version ? `${kind} ${version}` : kind)))
    }
  }

  /** `module.port` as an end of a wire. */
  private end(path: string | undefined): { module: string; port: string; ref: PortRef | null } | null {
    const dot = path?.lastIndexOf('.') ?? -1
    if (!path || dot < 1) return null
    const [module, port] = [path.slice(0, dot), path.slice(dot + 1)]
    const block = this.blocks.get(module)
    return { module, port, ref: block ? { block, port } : null }
  }

  connect({ attributes, params }: Element): void {
    const kind = attributes.get('kind')?.toLowerCase() ?? ''
    const [start, end] = [this.end(attributes.get('start')), this.end(attributes.get('end'))]
    if (!start || !end) return
    // An interrupt is written from the processor, and goes to it.
    const [from, to] = kind === 'interrupt' ? [end, start] : [start, end]
    if (!from.ref || !to.ref) {
      this.unresolved++
      return
    }
    const iface = ifaceOf(kind)
    const type = wireType(iface)
    const net = `${from.module}.${from.port}`
    const frequency = type === 'clock' ? this.frequency(from.module, from.port) : null
    this.drawing.port(from.ref.block, from.port, kind === 'conduit' ? 'inout' : 'out', iface)
    this.drawing.port(to.ref.block, to.port, kind === 'conduit' ? 'inout' : 'in', iface)
    if (type === 'clock') this.drawing.clocked(to.ref.block, net, frequency)
    const irq = kind === 'interrupt' ? params.get('irqNumber') : undefined
    this.drawing.wire({ type, from: from.ref, to: to.ref, net, iface, frequency, address: params.get('baseAddress'), label: irq && `IRQ ${irq}` })
  }

  /** An `<interface>` leads a port of a module out of the system. */
  export({ attributes }: Element): void {
    const inner = this.end(attributes.get('internal'))?.ref
    const name = attributes.get('name')
    if (!inner || !name) return
    const iface = ifaceOf(attributes.get('type')?.toLowerCase() ?? '')
    const inwards = iface !== 'native' && attributes.get('dir') !== 'start'
    const outer: PortRef = { block: this.drawing.outside(inwards ? 'in' : 'out'), port: name }
    const [innerDir, outerDir]: Dir[] = iface === 'native' ? ['inout', 'inout'] : inwards ? ['in', 'out'] : ['out', 'in']
    this.drawing.port(inner.block, inner.port, innerDir!, iface)
    this.drawing.port(outer.block, outer.port, outerDir!, iface)
    const type = wireType(iface)
    if (type === 'clock' && inwards) this.drawing.clocked(inner.block, name)
    this.drawing.wire({ type, from: inwards ? outer : inner, to: inwards ? inner : outer, net: name, iface })
  }

  /** What a module's clock output runs at: a clock source's frequency, or the one a PLL is set to for that output. */
  private frequency(module: string, port: string): string | null {
    const params = this.modules.get(module)?.params
    const source = Number(params?.get('clockFrequency')) || 0
    if (source > 0 && /^(clk|clk_out|clock)$/i.test(port)) return frequencyText(source)
    const output = /\d+$/.exec(port)?.[0] ?? '0'
    const mhz = parseFloat(params?.get(`gui_output_clock_frequency${output}`) ?? params?.get(`output_clock_frequency${output}`) ?? '')
    return frequencyText(mhz > 0 ? mhz * 1e6 : source)
  }

  finish(): Draft {
    if (this.unresolved) this.warnings.push(warning('unresolvedEnds', this.unresolved))
    return this.drawing.finish(this.warnings)
  }
}
