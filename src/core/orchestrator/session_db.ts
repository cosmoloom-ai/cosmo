import fs from 'node:fs'
import path from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import type { SavedChat } from '../session/chat'
import type { Counted, Stats, UsedRow } from '../session/stats'
import type { TurnUsage } from '../session/types'
import { keepAside, logWarn } from '../store'
import { reason } from '../util/paths'
import { change, transaction } from '../util/sqlite'
import * as usage from './usage_table'

export const FILE = 'sessions.db'
/** A copy that is at most a day older: it takes the place of a damaged database. */
export const COPY = 'sessions.copy.db'
const COPY_EVERY_MS = 24 * 3600 * 1000

/** Later versions only add tables and columns, so that an older Cosmo still reads what it knows. */
const VERSION = 2
const TABLES = `
  CREATE TABLE sessions (no INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, record TEXT NOT NULL, chat TEXT NOT NULL DEFAULT '{}', written INTEGER NOT NULL);
  CREATE INDEX sessions_written ON sessions(written);
  CREATE TABLE entries (session INTEGER NOT NULL REFERENCES sessions(no) ON DELETE CASCADE, seq INTEGER NOT NULL, ts INTEGER NOT NULL, key TEXT, delivery TEXT, item TEXT NOT NULL, PRIMARY KEY (session, seq));
`

/** A session without its chat. */
export interface SessionRow {
  id: string
  /** JSON. */
  record: string
  /** Unix milliseconds. */
  written: number
}

/**
 * The sessions of a workspace with their chats, in `.cosmo/runs/sessions.db`. A chat grows by an entry at a time, and only what changed
 * is written: that takes well under a millisecond, however long the chat is.
 */
export class SessionDb {
  private db: DatabaseSync | null = null
  /** Which file is open: one that was deleted meanwhile (`git clean`) is made anew. */
  private opened: string | null = null
  private copy_at = Infinity
  private copying: Promise<void> | null = null

  constructor(private readonly dir: string) {}

  /** What `read` makes of the sessions written last, at most `most`; those in `always` come first, however old. Null leaves its place to the next one. */
  newest<T>(always: readonly string[], most: number, read: (row: SessionRow) => T | null): T[] {
    return this.use((db) => {
      const found: T[] = []
      const rows = db.prepare('SELECT id, record, written FROM sessions ORDER BY id IN (SELECT value FROM json_each(?)) DESC, written DESC')
      for (const row of rows.iterate(JSON.stringify(always))) {
        if (found.length >= most) break
        const one = read(row as unknown as SessionRow)
        if (one !== null) found.push(one)
      }
      return found
    })
  }

  /** When each session was written last. */
  written(): Map<string, number> {
    const rows = this.use((db) => db.prepare('SELECT id, written FROM sessions').all()) as unknown as Omit<SessionRow, 'record'>[]
    return new Map(rows.map(({ id, written }) => [id, written]))
  }

  /** The chat of a session, for `Chat.from`. */
  chat(id: string): object {
    return this.use((db) => {
      const row = db.prepare('SELECT no, chat FROM sessions WHERE id = ?').get(id) as { no: number; chat: string } | undefined
      if (!row) return {}
      const entries = db.prepare('SELECT seq, ts, key, delivery, item FROM entries WHERE session = ? ORDER BY seq').all(row.no)
      return { ...(JSON.parse(row.chat) as object), entries: (entries as unknown as EntryRow[]).map(entryOf) }
    })
  }

  /**
   * Write a session. `known`: when its row was written as far as the caller knows. `changes` gives what is new in its chat since then, or
   * the `whole` of it when the row is another one: another Cosmo wrote it, or the file is new. Null leaves the chat as it is.
   */
  put({ id, record, written }: SessionRow, known: number | null, changes: (whole: boolean) => SavedChat | null): void {
    this.use((db) => transaction(db, () => {
      const row = db.prepare('SELECT written FROM sessions WHERE id = ?').get(id) as { written: number } | undefined
      const chat = changes(!row || row.written !== known)
      const upsert = 'INSERT INTO sessions (id, record, written) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET record = excluded.record, written = excluded.written'
      const { no } = db.prepare(`${upsert} RETURNING no`).get(id, record, written) as { no: number }
      if (chat) putChat(db, no, chat)
    }))
    if (Date.now() >= this.copy_at) this.copy()
  }

  remove(id: string): void {
    this.use((db) => {
      change(db.prepare('DELETE FROM sessions WHERE id = ?'), id)
      // Gives the room back to the disk.
      change(db.prepare('PRAGMA incremental_vacuum'))
    })
    // What the user removed is not to stay in the copy.
    if (isFile(path.join(this.dir, COPY))) this.copy_at = 0
  }

  /** The conversations with agents that the sessions had, by the agents' own ids. */
  conversations(): Set<string> {
    const rows = this.use((db) => db.prepare("SELECT json_extract(record, '$.session') AS id FROM sessions").all()) as { id: string | null }[]
    return new Set(rows.flatMap(({ id }) => id ?? []))
  }

  /** What each of these conversations used, as its record says it now. */
  putUsage(all: readonly { agent: Counted; conversation: string; rows: readonly UsedRow[] }[]): void {
    if (all.length === 0) return
    this.use((db) => transaction(db, () => {
      for (const { agent, conversation, rows } of all) usage.putConversation(db, agent, conversation, rows)
    }))
  }

  /** What a turn used, from an agent that keeps no record. */
  putTurn(agent: Counted, conversation: string, day: string, used: TurnUsage): void {
    this.use((db) => transaction(db, () => usage.putTurn(db, agent, conversation, day, used)))
  }

  /** What was used from the date `from` on. */
  usage(from: string): Stats {
    return this.use((db) => usage.sums(db, from))
  }

  /** It opens again when it is asked something. */
  async close(): Promise<void> {
    await this.copying
    this.shut()
  }

  private shut(): void {
    this.db?.close()
    this.db = null
  }

  private use<T>(work: (db: DatabaseSync) => T): T {
    try {
      return work(this.ready())
    } catch (e) {
      if (!isDamage(e)) throw e
      this.shut()
      this.replaceDamaged(e)
      return work(this.ready())
    }
  }

  private ready(): DatabaseSync {
    const file = path.join(this.dir, FILE)
    if (this.db && identity(file) === this.opened) return this.db
    this.shut()
    fs.mkdirSync(this.dir, { recursive: true })
    this.db = open(file)
    this.opened = identity(file)
    const since = fs.statSync(path.join(this.dir, COPY), { throwIfNoEntry: false })?.mtimeMs ?? fs.statSync(file).birthtimeMs
    this.copy_at = since + COPY_EVERY_MS
    return this.db
  }

  private copy(): void {
    this.copy_at = Infinity
    if (!this.db || this.copying) return
    const target = path.join(this.dir, COPY)
    const temp = `${target}.tmp~`
    fs.rmSync(temp, { force: true })
    this.copying = backup(this.db, temp)
      .then(() => fs.renameSync(temp, target))
      .catch((e: unknown) => logWarn(`no copy of ${FILE}: ${reason(e)}`))
      .finally(() => {
        this.copying = null
        this.copy_at = Date.now() + COPY_EVERY_MS
      })
  }

  /** The user is told where the damaged file is. The copy goes in its place, once: what is in it may be what does the damage. */
  private replaceDamaged(why: unknown): void {
    const file = path.join(this.dir, FILE)
    const copy = path.join(this.dir, COPY)
    logWarn(`${file} is damaged (${reason(why)}); kept as ${keepAside(file)}`)
    for (const end of ['-wal', '-shm']) fs.rmSync(file + end, { force: true })
    if (isFile(copy)) fs.renameSync(copy, file)
  }
}

type EntryRow = { seq: number; ts: number; key: string | null; delivery: string | null; item: string }

const entryOf = ({ delivery, item, ...place }: EntryRow): object => ({ ...place, ...(delivery !== null && { delivery }), item: JSON.parse(item) as unknown })

function putChat(db: DatabaseSync, no: number, { reset, first_seq, entries, rest }: SavedChat): void {
  change(db.prepare('UPDATE sessions SET chat = ? WHERE no = ?'), JSON.stringify(rest), no)
  if (reset) change(db.prepare('DELETE FROM entries WHERE session = ?'), no)
  else change(db.prepare('DELETE FROM entries WHERE session = ? AND seq < ?'), no, first_seq)
  const add = db.prepare('INSERT OR REPLACE INTO entries (session, seq, ts, key, delivery, item) VALUES (?, ?, ?, ?, ?, ?)')
  for (const { seq, ts, key, delivery, item } of entries) change(add, no, seq, ts, key ?? null, delivery ?? null, JSON.stringify(item))
}

/** The workspace may be somebody else's: what their file defines gets no rights, and a link in its place is not followed. */
function open(file: string): DatabaseSync {
  for (const name of [file, `${file}-wal`, `${file}-shm`]) if (fs.lstatSync(name, { throwIfNoEntry: false })?.isSymbolicLink()) fs.rmSync(name)
  const db = new DatabaseSync(file, { timeout: 1000, defensive: true })
  try {
    // The first has to come before everything that writes.
    db.exec('PRAGMA auto_vacuum = INCREMENTAL; PRAGMA trusted_schema = OFF; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON')
    transaction(db, () => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
      if (version >= VERSION) return
      db.exec(`${version === 0 ? TABLES : ''} ${usage.TABLE} PRAGMA user_version = ${VERSION}`)
    })
    return db
  } catch (e) {
    db.close()
    throw e
  }
}

const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26
/** The low byte is the kind of error, the rest says more about it. */
const isDamage = (e: unknown): boolean => [SQLITE_CORRUPT, SQLITE_NOTADB].includes(((e as { errcode?: number }).errcode ?? 0) & 0xff)

const isFile = (file: string): boolean => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? false

function identity(file: string): string | null {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  return stat ? `${stat.dev}:${stat.ino}` : null
}
