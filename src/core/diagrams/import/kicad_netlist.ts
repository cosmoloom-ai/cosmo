import { Slices } from '../../util/slices'
import { BoardDrawing, type NetEnd, type PartInfo } from './board'
import { isPassive, packageOf, partKind, partNumberOf } from './part_names'
import { type Sexpr, kid, kids, parseSexpr, value } from './sexpr'
import type { Draft } from './types'

/** KiCad netlists (`.net`) → a board drawing; null when the text is not one with components. */
export async function parseNetlist(text: string): Promise<Draft | null> {
  const tree = await parseSexpr(text)
  const netlist = kid(tree?.items, 'export')
  if (!tree?.balanced || !netlist) return null
  const board = new BoardDrawing()
  const libraryPins = readLibrary(netlist)
  /** Reference → the pins of its library part, by number. */
  const pins = new Map<string, Map<string, LibraryPin>>()
  for (const component of kids(kid(netlist, 'components'), 'comp')) {
    const reference = value(component, 'ref')
    if (!reference) continue
    if (isPassive(reference)) {
      board.omitted++
      continue
    }
    const source = kid(component, 'libsource')
    const [library, part] = [value(source, 'lib') ?? '', value(source, 'part') ?? '']
    const sheet = value(kid(component, 'sheetpath'), 'names')?.replace(/^\/+|\/+$/g, '')
    const footprint = value(component, 'footprint')
    board.part(reference, describePart({ reference, value: value(component, 'value') ?? '', library, part, footprint, description: value(source, 'description'), sheet }))
    pins.set(reference, libraryPins.get(`${library}:${part}`) ?? new Map())
  }
  if (!board.size) return null

  const slices = new Slices()
  const nets = kids(kid(netlist, 'nets'), 'net').filter((n) => !/^\/*(unconnected|no_connect|$)/i.test(value(n, 'name') ?? ''))
  const names = shortNames(nets.map((n) => value(n, 'name')!))
  for (const [i, net] of nets.entries()) {
    const ends = kids(net, 'node').map((node): NetEnd => {
      const [part, number] = [value(node, 'ref') ?? '', value(node, 'pin') ?? '']
      const known = pins.get(part)?.get(number)
      return { part, number, pin: value(node, 'pinfunction') || known?.name || number, type: value(node, 'pintype') ?? known?.type }
    })
    board.net(names[i]!, ends)
    if (slices.over()) await slices.pause()
  }
  return board.finish('KiCad', [])
}

interface LibraryPin {
  name: string | null
  type: string | null
}

/** `library:part` → its pins by number. */
function readLibrary(netlist: Sexpr[]): Map<string, Map<string, LibraryPin>> {
  const pins = (part: Sexpr[]): [string, LibraryPin][] => kids(kid(part, 'pins'), 'pin').map((p) => [value(p, 'num') ?? '', { name: value(p, 'name'), type: value(p, 'type') }])
  return new Map(kids(kid(netlist, 'libparts'), 'libpart').map((part) => [`${value(part, 'lib') ?? ''}:${value(part, 'part') ?? ''}`, new Map(pins(part))]))
}

/** `/Power/SDA` as `SDA`, unless another sheet has a net of that name. */
function shortNames(names: readonly string[]): string[] {
  const short = names.map((name) => name.split('/').filter(Boolean).at(-1) ?? name)
  const times = new Map<string, number>()
  for (const name of short) times.set(name, (times.get(name) ?? 0) + 1)
  return short.map((name, i) => (times.get(name) === 1 ? name : names[i]!.replace(/^\/+/, '')))
}

/** What KiCad's files say about a symbol. */
export interface Symbol {
  reference: string
  value: string
  library: string
  /** Its name in the library. */
  part: string
  footprint: string | null
  description: string | null
  sheet?: string
}

export function describePart({ reference, value: written, library, part, footprint, description, sheet }: Symbol): PartInfo {
  const partNumber = partNumberOf(written)
  return {
    label: partNumber || !written || written === '~' ? reference : `${reference} ${written}`,
    kind: partKind(reference, library, [written, part, description ?? '', library].join(' ')),
    description,
    partNumber,
    package: packageOf(footprint),
    sheet,
  }
}
