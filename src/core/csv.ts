/**
 * Tables in text (CSV, TSV) as the user edits them. A record that was not touched keeps its bytes, and a changed one keeps the spelling
 * (quotes too) of every cell that is the same, so a save shows in git as what was really edited. Every edit gives a new table and leaves
 * the old one as it was, which is what undo goes back to. Runs without Node.
 */

export type Delimiter = ',' | ';' | '\t'

/** One record. */
export interface Row {
  readonly cells: readonly string[]
  /** As it was read: its cells with their spelling, and its whole text while no column moved. */
  readonly source: { readonly text: string | null; readonly cells: readonly string[]; readonly tokens: readonly string[] } | null
  /** The line end after it; empty after a last record without one. */
  readonly eol: string
}

export interface Table {
  readonly delimiter: Delimiter
  readonly rows: readonly Row[]
  readonly bom: boolean
  /** The text ended with a line end (an empty text counts as one that did). */
  readonly final_newline: boolean
}

const BOM = '\ufeff'

/** The delimiter of a file: tabs in a `.tsv`, else the one its first line has most of. */
export function delimiterOf(text: string, path: string): Delimiter {
  if (/\.tsv$/i.test(path)) return '\t'
  const end = text.indexOf('\n')
  const line = (end < 0 ? text : text.slice(0, end)).replace(/"[^"]*"/g, '')
  const count = (d: Delimiter): number => line.split(d).length
  return ([';', '\t'] as const).reduce<Delimiter>((best, d) => (count(d) > count(best) ? d : best), ',')
}

/** Reads a text, up to `most` records. In quotes `""` is a quote, and line ends belong to the cell. */
export function parse(text: string, delimiter: Delimiter, most = Infinity): Table {
  const bom = text.startsWith(BOM)
  const body = bom ? text.slice(1) : text
  const rows: Row[] = []
  // What ends a plain cell; found by the engine, so long cells cost nothing.
  const stop = new RegExp(delimiter === '\t' ? '[\\t\\n]' : `[${delimiter}\\n]`, 'g')
  for (let at = 0; at < body.length && rows.length < most; ) {
    const start = at
    const cells: string[] = []
    const tokens: string[] = []
    let end = body.length
    let next = body.length
    let eol = ''
    for (let from = at; ; ) {
      const [value, after] = body[from] === '"' ? quoted(body, from) : ['', from]
      stop.lastIndex = after
      const found = stop.exec(body)
      const to = found ? found.index : body.length
      const isEnd = !found || found[0] === '\n'
      const crlf = isEnd && found !== null && to > from && body[to - 1] === '\r'
      const tokenEnd = crlf ? to - 1 : to
      const plain = after < tokenEnd ? body.slice(after, tokenEnd) : ''
      cells.push(value + (plain.includes('\r') ? plain.replaceAll('\r', '') : plain))
      tokens.push(body.slice(from, tokenEnd))
      if (isEnd) {
        end = tokenEnd
        next = found ? to + 1 : body.length
        eol = found ? (crlf ? '\r\n' : '\n') : ''
        break
      }
      from = to + 1
    }
    rows.push({ cells, source: { text: body.slice(start, end), cells, tokens }, eol })
    at = next
  }
  return { delimiter, rows, bom, final_newline: body === '' || body.endsWith('\n') }
}

/** The value of the quoted part that starts at `from`, and where it ends. */
function quoted(body: string, from: number): [value: string, end: number] {
  let value = ''
  for (let at = from + 1; ; ) {
    const quote = body.indexOf('"', at)
    if (quote < 0) return [value + body.slice(at), body.length]
    value += body.slice(at, quote)
    if (body[quote + 1] !== '"') return [value, quote + 1]
    value += '"'
    at = quote + 2
  }
}

/** The cells of the widest record. */
export const columnsOf = (table: Table): number => table.rows.reduce((most, { cells }) => Math.max(most, cells.length), 0)

/** The table as text: what changed is written anew, the rest as it was read. */
export function serialize({ delimiter, rows, bom, final_newline }: Table): string {
  const usual = rows.find(({ eol }) => eol)?.eol ?? '\n'
  const text = rows.map((row, i) => {
    const { cells, source, eol } = row
    const same = source?.text != null && source.cells === cells
    const record = same ? source.text! : serializeRecord(cells, delimiter, source?.cells ?? [], source?.tokens ?? [])
    return i + 1 < rows.length || final_newline ? record + (eol || usual) : record
  })
  return (bom ? BOM : '') + text.join('')
}

/** In quotes when it was, or when it could not be read back otherwise. */
export function serializeCell(value: string, delimiter: Delimiter, wasQuoted: boolean): string {
  const needs = wasQuoted || /["\r\n]/.test(value) || value.includes(delimiter) || value.startsWith(BOM)
  return needs ? `"${value.replaceAll('"', '""')}"` : value
}

const isWhole = (token: string): boolean => (token.startsWith('"') ? /^"(?:[^"]|"")*"$/.test(token) : !/["\r\n]/.test(token))

function serializeRecord(cells: readonly string[], delimiter: Delimiter, was: readonly string[], tokens: readonly string[]): string {
  // A record of one empty cell would be a blank line, and one of a single cell with a separator reads as several elsewhere.
  const alone = (value: string): boolean => cells.length === 1 && (value === '' || /[,;\t]/.test(value))
  return cells.map((value, i) => {
    const token = tokens[i]
    const wasQuoted = token?.startsWith('"') ?? false
    if (token !== undefined && was[i] === value && isWhole(token) && (wasQuoted || !alone(value))) return token
    return serializeCell(value, delimiter, wasQuoted || alone(value))
  }).join(delimiter)
}

const withRows = (table: Table, rows: readonly Row[]): Table => ({ ...table, rows })

/** Sets a cell; a short record grows to reach it. The same table when nothing changes. */
export function setCell(table: Table, row: number, column: number, value: string): Table {
  const found = table.rows[row]
  if (!found || (found.cells[column] ?? '') === value) return table
  const cells = [...found.cells]
  while (cells.length <= column) cells.push('')
  cells[column] = value
  return withRows(table, table.rows.with(row, { ...found, cells }))
}

/** An empty record at `at`. */
export function insertRow(table: Table, at: number): Table {
  const cells = new Array<string>(Math.max(columnsOf(table), 1)).fill('')
  return withRows(table, table.rows.toSpliced(at, 0, { cells, source: null, eol: '' }))
}

export function deleteRow(table: Table, row: number): Table {
  const removed = table.rows[row]
  if (!removed) return table
  const rows = table.rows.toSpliced(row, 1)
  // The last record keeps how the file ends.
  const last = rows.at(-1)
  if (last && row === rows.length && !last.eol) rows[row - 1] = { ...last, eol: removed.eol }
  return withRows(table, rows)
}

/** Changes the columns of every record, and what is known of their spelling the same way. */
function changeColumns(table: Table, change: (list: string[], row: number, isSource: boolean) => string[]): Table {
  return withRows(table, table.rows.map(({ cells, source, eol }, row) => ({
    cells: change([...cells], row, false),
    source: source && { text: null, cells: change([...source.cells], row, true), tokens: change([...source.tokens], row, true) },
    eol
  })))
}

/** An empty column at `at`, named `label` in the first record. */
export const insertColumn = (table: Table, at: number, label: string): Table => changeColumns(table, (list, row, isSource) => {
  const isHeader = row === 0 && !isSource
  while (isHeader && list.length < at) list.push('')
  if (at <= list.length) list.splice(at, 0, isHeader ? label : '')
  return list
})

export const deleteColumn = (table: Table, column: number): Table => changeColumns(table, (list, _, isSource) => {
  list.splice(column, 1)
  // A record has at least one cell.
  return list.length || isSource ? list : ['']
})

/** Changes the places of two columns. */
export const swapColumns = (table: Table, a: number, b: number): Table => changeColumns(table, (list, _, isSource) => {
  const last = Math.max(a, b)
  // The spelling of a record that did not reach that far no longer fits its cells.
  if (isSource && list.length <= last) return []
  while (list.length <= last) list.push('')
  ;[list[a], list[b]] = [list[b]!, list[a]!]
  return list
})

/** The records in the order of a column, the header first: numbers as numbers, empty cells last. Gives their places in the table. */
export function sorted(table: Table, column: number, direction: 'up' | 'down', compare: (a: string, b: string) => number): number[] {
  const value = (row: number): string => (table.rows[row]!.cells[column] ?? '').trim()
  const order = Array.from({ length: Math.max(table.rows.length - 1, 0) }, (_, i) => i + 1)
  const numbers = new Map(order.map((row) => [row, numberOf(value(row))]))
  const sign = direction === 'up' ? 1 : -1
  order.sort((a, b) => {
    const [x, y] = [value(a), value(b)]
    if (!x || !y) return Number(!x) - Number(!y) || a - b
    const [m, n] = [numbers.get(a)!, numbers.get(b)!]
    const isNumber = !Number.isNaN(m) && !Number.isNaN(n)
    return sign * (isNumber ? m - n : compare(x, y)) || a - b
  })
  return table.rows.length ? [0, ...order] : []
}

/** `1,234.5`, `12 %`, `-3e4` as numbers; NaN for anything else. */
const numberOf = (text: string): number => (/^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?(e[-+]?\d+)?\s*%?$/i.test(text) && /\d/.test(text) ? Number(text.replace(/[,%\s]/g, '')) : NaN)
