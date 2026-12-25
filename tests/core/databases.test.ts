import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { reader } from '../../src/core/databases/reader'
import { SessionDb } from '../../src/core/orchestrator/session_db'
import { CELL_CHARS, type RowsRequest } from '../../src/shared/databases'
import { folder } from './util/sandbox'

const ask = (table: string, more: Partial<RowsRequest> = {}): RowsRequest => ({ table, from: 0, most: 10, sort: null, find: '', ...more })

/** A database with a table of every kind, closed as Cosmo leaves it. */
function made(work?: (db: DatabaseSync) => void): string {
  const dir = folder('databases')
  const db = new DatabaseSync(path.join(dir, 'sessions.db'))
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE notes (title TEXT, n INTEGER, body);
    CREATE TABLE "odd ""name" (day TEXT, agent TEXT, sum REAL, PRIMARY KEY (day, agent)) WITHOUT ROWID;
    INSERT INTO notes VALUES ('b', 9007199254740993, NULL), ('a 100%', 2, x'c0ff'), ('c', 1, '${'long '.repeat(200)}');
    INSERT INTO "odd ""name" VALUES ('2026-12-25', 'codex', 1.5), ('2026-12-24', 'grok', 2)`)
  work?.(db)
  db.close()
  return dir
}

it('lists the databases of a project with their tables', async () => {
  const dir = made()
  fs.writeFileSync(path.join(dir, 'sessions.copy.db'), 'no database at all, but long enough to be looked at')
  fs.writeFileSync(path.join(dir, 'r-1.log'), '')
  fs.symlinkSync(path.join(dir, 'sessions.db'), path.join(dir, 'link.db'))
  expect(reader.list(dir)).toEqual([
    { name: 'sessions.db', bytes: expect.any(Number), error: null, tables: [{ name: 'notes', rows: 3 }, { name: 'odd "name', rows: 2 }] },
    { name: 'sessions.copy.db', bytes: 51, error: expect.stringContaining('not a database'), tables: [] }
  ])
  expect(reader.list(path.join(dir, 'nowhere'))).toEqual([])
})

it('gives the rows as text, in parts, in the order asked for, and those with a text in them', () => {
  const dir = made()
  const all = reader.rows(dir, 'sessions.db', ask('notes'))
  expect(all).toMatchObject({ columns: ['title', 'n', 'body'], total: 3 })
  expect(all.rows.map(({ cells }) => cells)).toEqual([['b', '9007199254740993', null], ['a 100%', '2', '2 bytes'], ['c', '1', 'long '.repeat(200).slice(0, CELL_CHARS + 1)]])
  const titles = (more: Partial<RowsRequest>): (string | null | undefined)[] => reader.rows(dir, 'sessions.db', ask('notes', more)).rows.map(({ cells }) => cells[0])
  expect(titles({ sort: { column: 'n', down: false } })).toEqual(['c', 'a 100%', 'b'])
  expect(titles({ sort: { column: 'title', down: true }, from: 1, most: 1 })).toEqual(['b'])
  expect(reader.rows(dir, 'sessions.db', ask('notes', { find: '0%', most: 1 }))).toMatchObject({ total: 1, rows: [{ cells: ['a 100%', '2', '2 bytes'] }] })
  expect(titles({ find: '_' })).toEqual([])
  expect(titles({ find: 'LONG' })).toEqual(['c'])
})

it('gives the whole of a cell by its row, in tables with and without row numbers', () => {
  const dir = made()
  const whole = (table: string, column: string, row: number): string | null =>
    reader.cell(dir, 'sessions.db', { table, column, key: reader.rows(dir, 'sessions.db', ask(table)).rows[row]!.key })
  expect(whole('notes', 'body', 2)).toBe('long '.repeat(200))
  expect(whole('notes', 'body', 1)).toBe('C0FF')
  expect(whole('notes', 'body', 0)).toBe(null)
  expect(whole('notes', 'n', 0)).toBe('9007199254740993')
  expect(whole('odd "name', 'sum', 1)).toBe('1.5')
  expect(reader.cell(dir, 'sessions.db', { table: 'notes', column: 'body', key: '[99]' })).toBe(null)
})

it('takes no names but those that are there', () => {
  const dir = made()
  expect(() => reader.rows(dir, '../sessions.db', ask('notes'))).toThrow('no database')
  expect(() => reader.rows(dir, 'sessions.db', ask('sqlite_schema'))).toThrow('no table')
  expect(() => reader.rows(dir, 'sessions.db', ask('notes', { sort: { column: 'n; DROP TABLE notes', down: false } }))).toThrow('no column')
  expect(() => reader.cell(dir, 'sessions.db', { table: 'notes', column: '_rowid_', key: '[1]' })).toThrow('no column')
})

it('leaves the folder as it is, and reads what is being written to', async () => {
  const dir = made()
  const before = fs.readFileSync(path.join(dir, 'sessions.db'))
  reader.list(dir)
  expect(fs.readdirSync(dir)).toEqual(['sessions.db'])
  expect(fs.readFileSync(path.join(dir, 'sessions.db')).equals(before)).toBe(true)

  const live = folder('databases')
  const db = new SessionDb(live)
  db.put({ id: 'r-1', record: '{}', written: 1 }, null, () => null)
  expect(reader.rows(live, 'sessions.db', ask('sessions'))).toMatchObject({ total: 1, rows: [{ cells: ['1', 'r-1', '{}', '{}', '1'] }] })
  db.put({ id: 'r-2', record: '{}', written: 2 }, null, () => null)
  expect(reader.list(live)[0]!.tables).toEqual([{ name: 'entries', rows: 0 }, { name: 'sessions', rows: 2 }, { name: 'usage', rows: 0 }])
  await db.close()
})
