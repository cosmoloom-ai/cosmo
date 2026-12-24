import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { transaction } from '../../util/sqlite'

/** Raised whenever the tables, or what is read out of a file, change: an older index is made anew. */
const VERSION = 1

const TABLES = `
  CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, mtime REAL NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, lines INTEGER NOT NULL);
  CREATE TABLE symbols (file INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE, name TEXT NOT NULL COLLATE NOCASE, kind TEXT NOT NULL, line INTEGER NOT NULL, end INTEGER NOT NULL, signature TEXT NOT NULL, parent TEXT NOT NULL);
  CREATE INDEX symbols_file ON symbols(file, line);
  CREATE INDEX symbols_name ON symbols(name);
  CREATE TABLE imports (file INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE, spec TEXT NOT NULL, target TEXT);
  CREATE INDEX imports_file ON imports(file);
  CREATE INDEX imports_target ON imports(target);
  CREATE VIRTUAL TABLE words USING fts5(path, names, body, content='', contentless_delete=1, tokenize='porter unicode61');
`

/** The index of one folder. It can be made again at any time, so nothing is waited for on the disk. */
export function openIndex(file: string): DatabaseSync {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    return open(file)
  } catch {
    // Of another version, or broken.
    for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true })
    return open(file)
  }
}

function open(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA cache_size = -8000')
    const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version === VERSION) return db
    if (version !== 0) throw new Error(`index version ${version}`)
    transaction(db, () => db.exec(`${TABLES} PRAGMA user_version = ${VERSION}`))
    return db
  } catch (e) {
    db.close()
    throw e
  }
}
