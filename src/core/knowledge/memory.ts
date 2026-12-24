import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { termsOf } from './code'
import { change, transaction } from '../util/sqlite'

/** What somebody decided, what a piece of work came to, or what went wrong until some files were changed. */
export type NoteKind = 'decision' | 'handoff' | 'solved'

export interface NewNote {
  kind: NoteKind
  title: string
  text: string
  /** The files it is about, as paths in the project. */
  files: string[]
  /** The commit it was true at, and the branch; null: none. */
  commit: string | null
  branch: string | null
  /** The session it comes from. */
  session: string | null
}

export interface Note extends NewNote {
  id: number
  /** Unix seconds. */
  created: number
  /** What each of its files held then; null: it was not there. */
  hashes: (string | null)[]
}

/** A check somebody ran, with what came of it the last time. */
export interface CheckRun {
  /** The folder it was run in: the project, or one of its worktrees. */
  folder: string
  command: string
  /** It looks at the whole project. */
  whole: boolean
  ok: boolean
  counts: string
  failures: string
  /** Unix milliseconds when it began. */
  at: number
}

const VERSION = 1
const TABLES = `
  CREATE TABLE notes (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, files TEXT NOT NULL, hashes TEXT NOT NULL, commit_id TEXT, branch TEXT, session TEXT, created INTEGER NOT NULL);
  CREATE VIRTUAL TABLE note_words USING fts5(title, text, files, content='', contentless_delete=1, tokenize='porter unicode61');
`
/** Came later. An earlier Cosmo does without it, so the version stays. */
const CHECKS = `
  CREATE TABLE IF NOT EXISTS checks (folder TEXT NOT NULL, command TEXT NOT NULL, whole INTEGER NOT NULL, ok INTEGER NOT NULL, counts TEXT NOT NULL, failures TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (folder, command)) WITHOUT ROWID;
`
/** The oldest of these go first; decisions stay. */
const MOST: Partial<Record<NoteKind, number>> = { handoff: 400, solved: 100 }
const MOST_CHECKS = 200

/** What was decided and done in a project, shared by all its sessions and worktrees. Only facts are kept, each with the files it is about, so that it shows when it is out of date. */
export class Memory {
  private readonly db: DatabaseSync

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000')
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version === 0) transaction(this.db, () => this.db.exec(`${TABLES} PRAGMA user_version = ${VERSION}`))
    else if (version > VERSION) throw new Error('The memory of this project is from a newer Cosmo.')
    this.db.exec(CHECKS)
  }

  close(): void {
    this.db.close()
  }

  /** Keep a note. It takes the place of an earlier one of its kind with the same title, or of what the same session came to before. */
  add(note: NewNote, hashes: (string | null)[], created = Math.floor(Date.now() / 1000)): number {
    return transaction(this.db, () => {
      const same = (note.kind === 'handoff'
        ? this.db.prepare("SELECT id FROM notes WHERE kind = 'handoff' AND session = ?").all(note.session)
        : this.db.prepare('SELECT id FROM notes WHERE kind = ? AND title = ? COLLATE NOCASE').all(note.kind, note.title)) as { id: number }[]
      for (const { id } of same) this.drop(id)
      const { lastInsertRowid } = this.db
        .prepare('INSERT INTO notes (kind, title, text, files, hashes, commit_id, branch, session, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(note.kind, note.title, note.text, JSON.stringify(note.files), JSON.stringify(hashes), note.commit, note.branch, note.session, created)
      const id = Number(lastInsertRowid)
      change(this.db.prepare('INSERT INTO note_words (rowid, title, text, files) VALUES (?, ?, ?, ?)'), id, note.title, note.text, note.files.join(' '))
      const old = this.db.prepare('SELECT id FROM notes WHERE kind = ? ORDER BY id DESC LIMIT -1 OFFSET ?').all(note.kind, MOST[note.kind] ?? Number.MAX_SAFE_INTEGER) as { id: number }[]
      for (const one of old) this.drop(one.id)
      return id
    })
  }

  /** The notes that have most to do with a text, the best first. */
  about(text: string, limit: number): Note[] {
    const terms = termsOf(text)
    if (terms.length === 0) return []
    const rows = this.db
      .prepare('SELECT n.* FROM note_words w JOIN notes n ON n.id = w.rowid WHERE note_words MATCH ? ORDER BY bm25(note_words, 4.0, 1.0, 3.0) LIMIT ?')
      .all(terms.map((term) => `"${term}"`).join(' OR '), limit)
    return rows.map(noteOf)
  }

  /** The newest ones of a kind. */
  latest(kind: NoteKind, limit: number): Note[] {
    return this.db.prepare('SELECT * FROM notes WHERE kind = ? ORDER BY id DESC LIMIT ?').all(kind, limit).map(noteOf)
  }

  /** Keep what came of a check. Returns what came of it before, in the same folder; null: it was not run there. One that is older than what is known is left out. */
  checked(run: CheckRun): CheckRun | null {
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT * FROM checks WHERE folder = ? AND command = ?').get(run.folder, run.command)
      const before = row ? checkOf(row) : null
      if (before && before.at > run.at) return before
      const { folder, command, whole, ok, counts, failures, at } = run
      this.db.prepare('INSERT OR REPLACE INTO checks (folder, command, whole, ok, counts, failures, at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(folder, command, Number(whole), Number(ok), counts, failures, at)
      change(this.db.prepare('DELETE FROM checks WHERE (folder, command) IN (SELECT folder, command FROM checks ORDER BY at DESC LIMIT -1 OFFSET ?)'), MOST_CHECKS)
      return before
    })
  }

  /** The checks of the whole project that were run in `folder`, the last one first; where there were none, those of its other folders. */
  checks(folder: string, limit: number): CheckRun[] {
    const all = this.db.prepare('SELECT * FROM checks WHERE whole = 1 ORDER BY folder = ? DESC, at DESC').all(folder).map(checkOf)
    const here = all.filter((one) => one.folder === folder)
    const list = here.length > 0 ? here : all.filter((one, i) => all.findIndex(({ command }) => command === one.command) === i)
    return list.slice(0, limit)
  }

  private drop(id: number): void {
    change(this.db.prepare('DELETE FROM note_words WHERE rowid = ?'), id)
    change(this.db.prepare('DELETE FROM notes WHERE id = ?'), id)
  }
}

function noteOf(row: Record<string, unknown>): Note {
  const { commit_id: commit, files, hashes, ...rest } = row
  return { ...rest, commit, files: JSON.parse(files as string), hashes: JSON.parse(hashes as string) } as Note
}

const checkOf = (row: Record<string, unknown>): CheckRun => ({ ...(row as unknown as CheckRun), whole: row.whole === 1, ok: row.ok === 1 })
