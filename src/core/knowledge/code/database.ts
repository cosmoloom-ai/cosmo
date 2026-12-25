import type { DatabaseSync } from 'node:sqlite'
import { openRemade } from '../../util/sqlite'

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

/** The index of one folder. */
export const openIndex = (file: string): DatabaseSync => openRemade(file, { version: VERSION, tables: TABLES })
