import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

/** Runs a statement that changes something. Not with `run`: that reads the last row id too, which a word index can leave at a value no number holds. */
export function change(statement: StatementSync, ...values: SQLInputValue[]): void {
  statement.all(...values)
}

/** All of `work`, or nothing of it. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** What a database holds that can be made again at any time. `version` moves with the tables and with what is put into them. */
export interface Remade {
  version: number
  tables: string
}

/** Opens such a database. One of another version, or a broken one, is made anew. */
export function openRemade(file: string, what: Remade): DatabaseSync {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  try {
    return open(file, what)
  } catch {
    removeDatabase(file)
    return open(file, what)
  }
}

export function removeDatabase(file: string): void {
  for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true })
}

function open(file: string, { version, tables }: Remade): DatabaseSync {
  const db = new DatabaseSync(file, { timeout: 5000 })
  try {
    // Without waiting for the disk: what a crash takes is read again.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA foreign_keys = ON; PRAGMA cache_size = -8000; PRAGMA journal_size_limit = 4000000')
    const { user_version: found } = db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (found === version) return db
    if (found !== 0) throw new Error(`version ${found}`)
    transaction(db, () => db.exec(`${tables} PRAGMA user_version = ${version}`))
    return db
  } catch (e) {
    db.close()
    throw e
  }
}

/** Opens a database for one question. It may be somebody else's: what it defines gets no rights, and nothing is written, not even the files that SQLite puts beside it. */
export function lookInto<T>(file: string, ask: (db: DatabaseSync) => T): T {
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

const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26
/** The low byte is the kind of error, the rest says more about it. */
export const isDamage = (e: unknown): boolean => [SQLITE_CORRUPT, SQLITE_NOTADB].includes(((e as { errcode?: number }).errcode ?? 0) & 0xff)
