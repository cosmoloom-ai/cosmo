import { type Sexpr, kid, kids, value, word } from './sexpr'

/** The value of the first property with one of these names. */
export function property(x: Sexpr[], ...names: string[]): string | null {
  const p = kids(x, 'property').find((p) => names.includes(word(p, 1) ?? ''))
  return p ? word(p, 2) : null
}

/** `(at x y angle)`. */
export function position(x: Sexpr[]): { x: number; y: number; angle: number } | null {
  const at = kid(x, 'at')
  const [px, py, angle] = [1, 2, 3].map((i) => parseFloat(word(at, i) ?? ''))
  return Number.isFinite(px) && Number.isFinite(py) ? { x: px!, y: py!, angle: angle || 0 } : null
}

/** A sheet as drawn on the one that holds it. */
export interface SheetSymbol {
  /** The file it is drawn in. */
  file: number
  name: string
  fileName: string | null
  uuid: string | null
  pins: Map<string, { x: number; y: number }>
}

/** Which of the pasted files is which sheet of which other one. */
export class SheetTree {
  readonly symbols: readonly SheetSymbol[]
  /** Sheets whose file was not pasted. */
  readonly missing: readonly SheetSymbol[]
  private parents = new Map<number, SheetSymbol>()
  private files = new Map<SheetSymbol, number>()
  private root: number

  constructor(files: readonly Sexpr[][]) {
    this.symbols = files.flatMap((file, i) => kids(file, 'sheet').map((sheet) => readSymbol(sheet, i)))
    const free = new Set(this.symbols)
    for (const find of [byInstances, byLabels]) {
      for (const [i, file] of files.entries()) {
        const symbol = this.parents.has(i) ? null : find(file, i, free)
        if (!symbol) continue
        this.parents.set(i, symbol)
        this.files.set(symbol, i)
        free.delete(symbol)
      }
    }
    this.missing = [...free]
    this.root = files.findIndex((_, i) => !this.parents.has(i))
  }

  /** The file of a sheet, null when it was not pasted. */
  fileOf(symbol: SheetSymbol): number | null {
    return this.files.get(symbol) ?? null
  }

  /** `Power/Charger`; empty for the root sheet. */
  pathOf(file: number): string {
    const names: string[] = []
    const seen = new Set<SheetSymbol>()
    for (let symbol = this.parents.get(file); symbol && !seen.has(symbol); symbol = this.parents.get(symbol.file)) {
      seen.add(symbol)
      names.unshift(symbol.name)
    }
    return names.length || file === this.root ? names.join('/') : `#${file + 1}`
  }
}

function readSymbol(sheet: Sexpr[], file: number): SheetSymbol {
  const pins = kids(sheet, 'pin').flatMap((p) => {
    const [name, at] = [word(p, 1), position(p)]
    return name && at ? [[name, at] as const] : []
  })
  return { file, uuid: value(sheet, 'uuid'), name: property(sheet, 'Sheetname', 'Sheet name') ?? '?', fileName: property(sheet, 'Sheetfile', 'Sheet file'), pins: new Map(pins) }
}

/** Its symbols say which sheet they are on: `(path "/<root>/<sheet>" …)`. */
function byInstances(file: Sexpr[], index: number, free: ReadonlySet<SheetSymbol>): SheetSymbol | null {
  const byUuid = new Map([...free].filter((s) => s.uuid && s.file !== index).map((s) => [s.uuid!, s]))
  if (!byUuid.size) return null
  for (const symbol of kids(file, 'symbol')) {
    for (const project of kids(kid(symbol, 'instances'), 'project')) {
      for (const path of kids(project, 'path')) {
        const sheet = byUuid.get(word(path, 1)?.split('/').filter(Boolean).at(-1) ?? '')
        if (sheet) return sheet
      }
    }
  }
  return null
}

/** The sheet whose pins are named like the most of its hierarchical labels. */
function byLabels(file: Sexpr[], index: number, free: ReadonlySet<SheetSymbol>): SheetSymbol | null {
  const labels = new Set(kids(file, 'hierarchical_label').map((l) => word(l, 1)))
  let best: { sheet: SheetSymbol; hits: number } | null = null
  for (const sheet of free) {
    if (sheet.file === index) continue
    const hits = [...sheet.pins.keys()].filter((name) => labels.has(name)).length
    if (hits > (best?.hits ?? 0)) best = { sheet, hits }
  }
  return best?.sheet ?? null
}
