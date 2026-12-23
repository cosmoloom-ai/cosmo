/**
 * Jupyter notebooks (`.ipynb`) as cells, written back the way Jupyter writes them: the keys in the order they were read, its indent,
 * sources as lists of lines. What Cosmo does not know (metadata, attachments, fields of other tools) stays as it was, numbers with their
 * spelling. Every edit gives a new notebook and leaves the old one as it was. Runs without Node.
 */

export type CellKind = 'code' | 'markdown' | 'raw'
export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }
export type JsonObject = { readonly [key: string]: Json }

export interface Cell {
  /** Names the cell while the notebook is open. */
  readonly key: number
  readonly kind: CellKind
  readonly source: string
  readonly outputs: readonly JsonObject[]
  readonly execution_count: number | null
  /** The cell as it was read: all else is kept from here. */
  readonly raw: JsonObject
}

export interface Notebook {
  readonly cells: readonly Cell[]
  readonly root: JsonObject
  readonly indent: number
  readonly final_newline: boolean
}

let keys = 0

export const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)
/** A text of the format: one string, or a list of its parts. */
export const joined = (value: Json | undefined): string => (Array.isArray(value) ? value.filter((v) => typeof v === 'string').join('') : typeof value === 'string' ? value : '')
/** A text as Jupyter writes it: its lines, each with its line end. */
export const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/** Reads a notebook; throws when it is none. */
export function parse(text: string): Notebook {
  const root = parseJson(text.replace(/^\ufeff/, ''))
  if (!isObject(root) || !Array.isArray(root.cells)) throw new Error('not a notebook')
  return { cells: (root.cells as Json[]).filter(isObject).map(readCell), root, indent: indentOf(text), final_newline: text.endsWith('\n') }
}

function readCell(raw: JsonObject): Cell {
  const kind = raw.cell_type === 'code' || raw.cell_type === 'markdown' ? raw.cell_type : 'raw'
  const count = raw.execution_count
  return {
    key: ++keys, kind, source: joined(raw.source), raw,
    outputs: Array.isArray(raw.outputs) ? (raw.outputs as Json[]).filter(isObject) : [],
    execution_count: isNumber(count) ? Number(plain(count)) : null
  }
}

export function serialize({ cells, root, indent, final_newline }: Notebook): string {
  // In the place it had: replacing a field keeps the order.
  return JSON.stringify({ ...root, cells: cells.map(writeCell) }, null, indent) + (final_newline ? '\n' : '')
}

function writeCell({ kind, source, outputs, execution_count, raw }: Cell): JsonObject {
  // A source that was one string stays one.
  const cell: Record<string, Json> = { ...raw, source: typeof raw.source === 'string' ? source : lines(source) }
  if (kind === 'code') Object.assign(cell, { outputs, execution_count, metadata: raw.metadata ?? {} })
  const isNew = Object.keys(cell).some((key) => !(key in raw))
  return isNew ? sortedKeys(cell) : cell
}

/** The fields in the order Jupyter gives new ones. */
export const sortedKeys = (object: JsonObject): JsonObject => Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)))

/** The spaces the first nested line starts with: Jupyter writes one, other tools two or four. */
function indentOf(text: string): number {
  const spaces = /^[^\n]*\n( {1,8})\S/.exec(text)?.[1]
  return spaces?.length ?? 1
}

/** The language of the code cells, lower case. */
export function languageOf({ root }: Notebook): string {
  const metadata = isObject(root.metadata) ? root.metadata : {}
  const { kernelspec, language_info } = metadata
  const named = (isObject(kernelspec) && kernelspec.language) || (isObject(language_info) && language_info.name) || 'python'
  return String(named).toLowerCase()
}

/** Cells carry an id from version 4.5 of the format on. */
function wantsIds({ root }: Notebook): boolean {
  const [major, minor] = [Number(plain(root.nbformat ?? 4)), Number(plain(root.nbformat_minor ?? 0))]
  return major > 4 || (major === 4 && minor >= 5)
}

/** An empty cell for `book`, as Jupyter makes one. */
export function newCell(book: Notebook, kind: CellKind, source = ''): Cell {
  const id: JsonObject = wantsIds(book) ? { id: crypto.randomUUID().slice(0, 8) } : {}
  const code: JsonObject = kind === 'code' ? { execution_count: null, outputs: [] } : {}
  return { key: ++keys, kind, source, outputs: [], execution_count: null, raw: sortedKeys({ cell_type: kind, metadata: {}, source: [], ...id, ...code }) }
}

export const insertCell = (book: Notebook, at: number, cell: Cell): Notebook => ({ ...book, cells: book.cells.toSpliced(at, 0, cell) })
export const deleteCell = (book: Notebook, key: number): Notebook => ({ ...book, cells: book.cells.filter((cell) => cell.key !== key) })

/** Moves a cell to the place `to` (as it is once the cell is taken out). */
export function moveCell(book: Notebook, key: number, to: number): Notebook {
  const cell = book.cells.find((c) => c.key === key)
  return cell ? insertCell(deleteCell(book, key), to, cell) : book
}

export function changeCell(book: Notebook, key: number, change: Partial<Pick<Cell, 'source' | 'outputs' | 'execution_count'>>): Notebook {
  const at = book.cells.findIndex((cell) => cell.key === key)
  return at < 0 ? book : { ...book, cells: book.cells.with(at, { ...book.cells[at]!, ...change }) }
}

/** Makes a cell one of another kind; only code has outputs. */
export function setKind(book: Notebook, key: number, kind: CellKind): Notebook {
  return { ...book, cells: book.cells.map((cell) => {
    if (cell.key !== key || cell.kind === kind) return cell
    const { outputs: _, execution_count: __, ...rest } = cell.raw
    return { ...cell, kind, outputs: [], execution_count: null, raw: { ...(kind === 'code' ? cell.raw : rest), cell_type: kind } }
  }) }
}

export const clearOutputs = (book: Notebook): Notebook => ({
  ...book, cells: book.cells.map((cell) => (cell.outputs.length || cell.execution_count !== null ? { ...cell, outputs: [], execution_count: null } : cell))
})

/** A number whose spelling JavaScript would change (`1.0`, `1e400`, a long id), kept as it is written. */
interface RawNumber {
  readonly rawJSON: string
}
interface RawJson {
  parse(text: string, reviver: (key: string, value: unknown, context: { source?: string }) => unknown): unknown
  rawJSON(text: string): RawNumber
}

function parseJson(text: string): unknown {
  const json = JSON as unknown as RawJson
  return json.parse(text, (_, value, { source }) => (typeof value === 'number' && source !== undefined && String(value) !== source ? json.rawJSON(source) : value))
}

const isRaw = (value: unknown): value is RawNumber => typeof value === 'object' && value !== null && 'rawJSON' in value
const isNumber = (value: unknown): boolean => typeof value === 'number' || isRaw(value)
/** A value that may be such a number, without its wrapping. */
const plain = (value: unknown): unknown => (isRaw(value) ? value.rawJSON : value)
