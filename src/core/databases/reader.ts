import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { CELL_CHARS, type CellRequest, type DatabaseInfo, type RowsRequest, type TableRows } from '../../shared/databases'
import { reason } from '../util/paths'

/** What is in the databases of a folder. Nothing here writes, not even the files that SQLite puts beside a database. */
export const reader = {
  list: (dir: string): DatabaseInfo[] =>
    namesIn(dir).map((name) => {
      const about = { name, bytes: sizeOf(path.join(dir, name)) + sizeOf(path.join(dir, `${name}-wal`)) }
      try {
        return { ...about, error: null, tables: use(dir, name, (db) => tablesOf(db).map((table) => ({ name: table.name, rows: count(db, `FROM ${quoted(table.name)}`) }))) }
      } catch (e) {
        return { ...about, error: reason(e), tables: [] }
      }
    }),

  rows: (dir: string, name: string, { table, from, most, sort, find }: RowsRequest): TableRows =>
    use(dir, name, (db) => {
      const { columns, key } = shapeOf(db, table)
      if (sort && !columns.includes(sort.column)) throw new Error(`no column ${sort.column} in ${table}`)
      const where = find ? `WHERE ${columns.map((column) => `${quoted(column)} LIKE ?1 ESCAPE '\\'`).join(' OR ')}` : ''
      const words = find ? [`%${find.replace(/[\\%_]/g, '\\$&')}%`] : []
      const order = [...(sort ? [`${quoted(sort.column)} ${sort.down ? 'DESC' : 'ASC'}`] : []), ...key].join(', ')
      const cells = columns.map((column) => `CASE typeof(${quoted(column)}) WHEN 'blob' THEN length(${quoted(column)}) || ' bytes' ELSE substr(${quoted(column)}, 1, ${CELL_CHARS + 1}) END`)
      const query = db.prepare(`SELECT json_array(${key.join(', ')}), ${cells.join(', ')} FROM ${quoted(table)} ${where} ORDER BY ${order} LIMIT ${Math.trunc(most)} OFFSET ${Math.trunc(from)}`)
      query.setReturnArrays(true)
      const rows = (query.all(...words) as unknown as [string, ...(string | null)[]][]).map(([key, ...cells]) => ({ key, cells }))
      return { columns, rows, total: count(db, `FROM ${quoted(table)} ${where}`, words) }
    }),

  /** The whole of a cell; bytes as hexadecimal digits. Null: it is empty, or its row is gone. */
  cell: (dir: string, name: string, { table, column, key: at }: CellRequest): string | null =>
    use(dir, name, (db) => {
      const { columns, key } = shapeOf(db, table)
      if (!columns.includes(column)) throw new Error(`no column ${column} in ${table}`)
      const row = db.prepare(`SELECT CASE typeof(${quoted(column)}) WHEN 'blob' THEN hex(${quoted(column)}) ELSE CAST(${quoted(column)} AS TEXT) END AS value FROM ${quoted(table)}
        WHERE ${key.map((part, i) => `${part} = json_extract(?1, '$[${i}]')`).join(' AND ')}`).get(at)
      return (row as { value: string | null } | undefined)?.value ?? null
    })
}

const sizeOf = (file: string): number => fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0

/** The one in use first, then its copy. Links are left out: they lead who knows where. */
const namesIn = (dir: string): string[] =>
  (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []).filter((one) => one.isFile() && one.name.endsWith('.db')).map(({ name }) => name).sort((a, b) => a.length - b.length || a.localeCompare(b))

/** Opened for one question. The project may be somebody else's: what their file defines gets no rights. */
function use<T>(dir: string, name: string, ask: (db: DatabaseSync) => T): T {
  if (!namesIn(dir).includes(name)) throw new Error(`no database ${name}`)
  const file = path.join(dir, name)
  const still = pathToFileURL(file)
  still.searchParams.set('immutable', '1')
  // Without a log beside it nobody has it open, and it is read as it lies there: opened the usual way, it would get a new log.
  const db = new DatabaseSync(fs.existsSync(`${file}-wal`) ? file : still, { readOnly: true, defensive: true, timeout: 1000 })
  try {
    db.exec('PRAGMA trusted_schema = OFF')
    return ask(db)
  } finally {
    db.close()
  }
}

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

const tablesOf = (db: DatabaseSync): { name: string; wr: number }[] =>
  db.prepare("SELECT name, wr FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name").all() as { name: string; wr: number }[]

const count = (db: DatabaseSync, from: string, words: string[] = []): number => (db.prepare(`SELECT count(*) AS n ${from}`).get(...words) as { n: number }).n

/** The columns of a table, and what names its rows: their number, or in a table without numbers its primary key. */
function shapeOf(db: DatabaseSync, name: string): { columns: string[]; key: string[] } {
  const table = tablesOf(db).find((one) => one.name === name)
  if (!table) throw new Error(`no table ${name}`)
  const columns = db.prepare('SELECT name, pk FROM pragma_table_info(?)').all(name) as { name: string; pk: number }[]
  const primary = columns.filter(({ pk }) => pk > 0).sort((a, b) => a.pk - b.pk)
  return { columns: columns.map((one) => one.name), key: table.wr ? primary.map((one) => quoted(one.name)) : ['_rowid_'] }
}
