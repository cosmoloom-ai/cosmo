import { Slices } from '../../util/slices'
import { BoardDrawing } from './board'
import { Joined } from './joined'
import { type LibrarySymbol, pinsOf, placed, readLibrary } from './kicad_library'
import { type Symbol, describePart } from './kicad_netlist'
import { SheetTree, position, property } from './kicad_sheets'
import { SheetWires } from './kicad_wires'
import { isPassive } from './part_names'
import { type Sexpr, kid, kids, parseSexpr, value, word } from './sexpr'
import { type Draft, warning } from './types'

/**
 * KiCad schematics (`.kicad_sch`, one or several files after each other) → a board drawing; null when the text is none. The files hold
 * geometry, not nets, so the connections are worked out as the schematic editor does: what touches is joined, then what has the same name
 * (labels on their sheet, global labels and supplies everywhere, hierarchical labels with the pin of the sheet above).
 */
export async function parseSchematic(text: string): Promise<Draft | null> {
  const tree = await parseSexpr(text)
  const files = kids(tree?.items, 'kicad_sch')
  if (!tree || !files.length) return null
  const reader = new SchematicReader(files)
  for (const i of files.keys()) await reader.read(i)
  return reader.finish(tree.balanced)
}

/** A pin on a net. */
interface PlacedPin {
  net: number
  reference: string
  name: string
  number: string
  type: string
}

/** Which name a net takes when it has several. */
const RANK = { sheet_pin: 1, hierarchical_label: 2, label: 3, global_label: 4, power: 5 }

interface NetName {
  net: number
  name: string
  rank: number
}

interface Net {
  /** Of all parts, passive ones too. */
  pins: number
  drawn: PlacedPin[]
  name: NetName | null
}

class SchematicReader {
  private library: Map<string, LibrarySymbol>
  private sheets: SheetTree
  private joined = new Joined()
  private pins: PlacedPin[] = []
  private names: NetName[] = []
  private notConnected: number[] = []
  private parts = new Map<string, Symbol>()
  private buses = 0
  private withoutSymbol = 0
  private wiresSkipped = 0

  constructor(private files: readonly Sexpr[][]) {
    this.library = readLibrary(files)
    this.sheets = new SheetTree(files)
  }

  async read(file: number): Promise<void> {
    const sheet = this.files[file]!
    const wires = new SheetWires(this.joined, file)
    const slices = new Slices()
    for (const symbol of kids(sheet, 'symbol')) {
      this.symbol(symbol, file, wires)
      if (slices.over()) await slices.pause()
    }
    for (const wire of kids(sheet, 'wire')) {
      const points = kids(kid(wire, 'pts'), 'xy').map((p) => [Number(word(p, 1)), Number(word(p, 2))] as const)
      for (let i = 1; i < points.length; i++) wires.wire(points[i - 1]!, points[i]!)
    }
    for (const mark of kids(sheet, 'no_connect')) {
      const at = position(mark)
      if (at) this.notConnected.push(wires.at(at.x, at.y))
    }
    this.labels(sheet, file, wires)
    this.buses += kids(sheet, 'bus').length + kids(sheet, 'bus_entry').length
    this.wiresSkipped += await wires.join()
  }

  /** Names a net, and joins it with all others `scope` holds under that name. */
  private name(net: number, name: string, kind: keyof typeof RANK, scope: string): void {
    this.names.push({ net, name, rank: RANK[kind] })
    this.joined.join(net, this.joined.number(`${scope}|${name}`))
  }

  private labels(sheet: Sexpr[], file: number, wires: SheetWires): void {
    const scopes = { global_label: 'everywhere', label: `on ${file}`, hierarchical_label: `into ${file}` }
    for (const kind of ['global_label', 'label', 'hierarchical_label'] as const) {
      for (const label of kids(sheet, kind)) {
        const [name, at] = [word(label, 1), position(label)]
        if (name && at) this.name(wires.at(at.x, at.y), name, kind, scopes[kind])
      }
    }
    for (const symbol of this.sheets.symbols) {
      if (symbol.file !== file) continue
      const inner = this.sheets.fileOf(symbol)
      // Without its file a pin of the sheet only names the net it is on.
      for (const [name, at] of symbol.pins) this.name(wires.at(at.x, at.y), name, 'sheet_pin', inner === null ? `missing ${at.x} ${at.y} on ${file}` : `into ${inner}`)
    }
  }

  private symbol(symbol: Sexpr[], file: number, wires: SheetWires): void {
    const id = value(symbol, 'lib_id') ?? ''
    const definition = this.library.get(value(symbol, 'lib_name') ?? '') ?? this.library.get(id)
    const reference = referenceOf(symbol)
    const written = property(symbol, 'Value') ?? ''
    if (written === 'PWR_FLAG' || /^#FLG/i.test(reference)) return
    const power = definition?.power || reference.startsWith('#PWR')
    if (!power && !reference.startsWith('#') && !this.parts.has(reference)) {
      const [, library = '', part = ''] = /^(?:([^:]*):)?(.*)$/s.exec(id) ?? []
      const description = property(symbol, 'Description') || definition?.description || null
      this.parts.set(reference, { reference, value: written, library, part, footprint: property(symbol, 'Footprint'), description, sheet: this.sheets.pathOf(file) })
    }
    const at = position(symbol)
    if (!definition) this.withoutSymbol++
    if (!definition || !at) return

    const [unit, style] = [Number(value(symbol, 'unit')) || 1, Number(value(symbol, 'body_style') ?? value(symbol, 'convert')) || 1]
    for (const pin of pinsOf(this.library, definition, id)) {
      if ((pin.unit && pin.unit !== unit) || (pin.style && pin.style !== style)) continue
      const [dx, dy] = placed(pin, at.angle, value(symbol, 'mirror'))
      const net = wires.at(at.x + dx, at.y + dy)
      // A hidden supply pin is on the net of its name, wherever that is.
      const supply = power ? written || pin.name : pin.hidden && pin.type === 'power_in' ? pin.name : ''
      if (supply) this.name(net, supply, 'power', 'everywhere')
      if (!power) this.pins.push({ net, reference, name: pin.name, number: pin.number, type: pin.type })
    }
  }

  async finish(balanced: boolean): Promise<Draft | null> {
    const board = new BoardDrawing()
    const inOrder = [...this.parts.values()].sort((a, b) => byReference(a.reference, b.reference))
    for (const part of inOrder) {
      if (isPassive(part.reference)) board.omitted++
      else board.part(part.reference, describePart(part))
    }
    if (!board.size && !board.omitted) return null

    const slices = new Slices()
    for (const { pins, drawn, name } of this.nets(board).values()) {
      if (!drawn.length || (!name && pins < 2)) continue
      const label = (p: PlacedPin): string => (p.name && p.name !== '~' ? p.name : p.number)
      const net = name?.name ?? `Net-(${drawn[0]!.reference}-${label(drawn[0]!)})`
      board.net(net, drawn.map((p) => ({ part: p.reference, pin: label(p), number: p.number, type: p.type })))
      if (slices.over()) await slices.pause()
    }
    return board.finish(value(kid(this.files[0], 'title_block'), 'title') || 'kicad_sch', this.warnings(balanced))
  }

  /** The nets that pins are on, without those marked as not connected. */
  private nets(board: BoardDrawing): Map<number, Net> {
    const nets = new Map<number, Net>()
    for (const pin of this.pins) {
      const root = this.joined.root(pin.net)
      let net = nets.get(root)
      if (!net) nets.set(root, (net = { pins: 0, drawn: [], name: null }))
      net.pins++
      if (board.has(pin.reference)) net.drawn.push(pin)
    }
    for (const name of this.names) {
      const net = nets.get(this.joined.root(name.net))
      if (net && (!net.name || name.rank > net.name.rank || (name.rank === net.name.rank && name.name < net.name.name))) net.name = name
    }
    for (const mark of this.notConnected) nets.delete(this.joined.root(mark))
    return nets
  }

  private warnings(balanced: boolean): Draft['warnings'] {
    const missing = this.sheets.missing.map((s) => warning('sheetMissing', null, s.fileName ? `${s.name} (${s.fileName})` : s.name))
    const counts: [string, number][] = [['busesIgnored', this.buses], ['wiresSkipped', this.wiresSkipped], ['noLibSymbols', this.withoutSymbol]]
    return [...(balanced ? [] : [warning('unbalanced')]), ...missing, ...counts.filter(([, n]) => n > 0).map(([code, n]) => warning(code, n))]
  }
}

/** A symbol not yet numbered (`U?`) may have its number in the sheet it is used on. */
function referenceOf(symbol: Sexpr[]): string {
  const reference = property(symbol, 'Reference') ?? '?'
  if (!reference.endsWith('?')) return reference
  const paths = kids(kid(symbol, 'instances'), 'project').flatMap((project) => kids(project, 'path'))
  return paths.map((path) => value(path, 'reference')).find(Boolean) ?? reference
}

const collator = new Intl.Collator('en', { numeric: true })

/** `U2` before `U10`. */
export const byReference = (a: string, b: string): number => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
