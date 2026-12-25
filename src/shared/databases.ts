/** Of a value in a list of rows, in characters: more does not fit on a line. One that is longer comes with one more. */
export const CELL_CHARS = 300

/** One of the databases that Cosmo keeps in a project. */
export interface DatabaseInfo {
  /** Of its file. */
  name: string
  bytes: number
  tables: { name: string; rows: number }[]
  /** Why it cannot be read. */
  error: string | null
}

export interface RowsRequest {
  table: string
  from: number
  most: number
  sort: { column: string; down: boolean } | null
  /** Only rows with this text in one of their cells; empty: all. */
  find: string
}

export interface TableRow {
  /** Names the row in its table, whatever comes before it. */
  key: string
  cells: (string | null)[]
}

export interface TableRows {
  columns: string[]
  /** How many there are, not only here. */
  total: number
  rows: TableRow[]
}

export interface CellRequest {
  table: string
  column: string
  /** Of its row. */
  key: string
}
