import { position, property } from './kicad_sheets'
import { type Sexpr, kid, kids, value, word } from './sexpr'

export interface LibraryPin {
  name: string
  number: string
  type: string
  hidden: boolean
  x: number
  y: number
  /** 0: on every unit (body style) of the part. */
  unit: number
  style: number
}

export interface LibrarySymbol {
  pins: LibraryPin[]
  /** A supply symbol: its value names the net. */
  power: boolean
  /** The symbol it is a variant of, which has the pins. */
  extends: string | null
  description: string | null
}

/** The symbols the files carry a copy of, by library id. */
export function readLibrary(files: readonly Sexpr[][]): Map<string, LibrarySymbol> {
  const library = new Map<string, LibrarySymbol>()
  for (const symbol of files.flatMap((file) => kids(kid(file, 'lib_symbols'), 'symbol'))) {
    const name = word(symbol, 1)
    if (!name || library.has(name)) continue
    const units = kids(symbol, 'symbol').flatMap((part) => {
      // NAME_<unit>_<body style>
      const [, unit, style] = /_(\d+)_(\d+)$/.exec(word(part, 1) ?? '') ?? []
      return readPins(part, Number(unit ?? 0), Number(style ?? 0))
    })
    library.set(name, {
      pins: [...readPins(symbol, 0, 0), ...units],
      power: kid(symbol, 'power') !== undefined,
      extends: value(symbol, 'extends'),
      description: property(symbol, 'Description', 'ki_description'),
    })
  }
  return library
}

function readPins(body: Sexpr[], unit: number, style: number): LibraryPin[] {
  return kids(body, 'pin').flatMap((pin) => {
    const at = position(pin)
    const hidden = pin.includes('hide') || value(pin, 'hide') === 'yes'
    return at ? [{ name: value(pin, 'name') ?? '', number: value(pin, 'number') ?? '', type: word(pin, 1) ?? 'unspecified', hidden, x: at.x, y: at.y, unit, style }] : []
  })
}

/** The pins of a symbol, or of the one it is a variant of. */
export function pinsOf(library: ReadonlyMap<string, LibrarySymbol>, symbol: LibrarySymbol, id: string): LibraryPin[] {
  if (symbol.pins.length || !symbol.extends) return symbol.pins
  return (library.get(`${id.split(':')[0]}:${symbol.extends}`) ?? library.get(symbol.extends))?.pins ?? []
}

/** Where a pin is on the sheet, from the place of its symbol, which may be turned and mirrored. */
export function placed(pin: LibraryPin, angle: number, mirror: string | null): [dx: number, dy: number] {
  // Up is positive in a library, down on a sheet.
  let [x, y] = [pin.x, -pin.y]
  const quarters = ((Math.round(angle / 90) % 4) + 4) % 4
  for (let i = 0; i < quarters; i++) [x, y] = [y, -x]
  return [mirror === 'y' ? -x : x, mirror === 'x' ? -y : y]
}
