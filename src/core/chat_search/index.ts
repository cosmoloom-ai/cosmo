import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { FILE as SESSIONS } from '../orchestrator/session_db'
import { type SessionFile, sessionFiles } from '../session/session_files'
import { SessionSummary, summaryOf } from '../session/session_list'
import type { Turn } from '../session/turns'
import { clip } from '../session/types'
import { logWarn } from '../store/log'
import { mapLimit } from '../util/async'
import { folded, wordsOf } from '../util/folded'
import { reason } from '../util/paths'
import { change, lookInto, openRemade, transaction } from '../util/sqlite'
import { type KeptRow, readKept, readRecord } from './turns'
import type { ChatHit, Places, Question } from './types'

/** Raised whenever the tables change, or what is taken out of a conversation. */
const VERSION = 1
/** `words` goes by three letters each, so that a part of a word is found as well. `root`: the project whose session it is, when only Cosmo keeps it. */
const TABLES = `
  CREATE TABLE chats (no INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, root TEXT, stamp TEXT NOT NULL, inode TEXT NOT NULL, read INTEGER NOT NULL, updated INTEGER NOT NULL, about TEXT);
  CREATE TABLE turns (id INTEGER PRIMARY KEY, chat INTEGER NOT NULL REFERENCES chats(no) ON DELETE CASCADE, user INTEGER NOT NULL, text TEXT NOT NULL);
  CREATE INDEX turns_chat ON turns(chat);
  CREATE VIRTUAL TABLE words USING fts5(text, content='', contentless_delete=1, tokenize='trigram');
`
/** Letters the index needs at least; shorter words are looked for in the texts themselves. */
const SHORTEST = 3
/** Conversations read at once. */
const READERS = 6
const SNIPPET = 160

interface ChatRow {
  no: number
  path: string
  root: string | null
  stamp: string
  inode: string
  /** The byte up to which its file was read. */
  read: number
}

/** A conversation as it is now. `from`: `turns` are those after this byte; 0: all of them. */
interface Read {
  path: string
  root: string | null
  stamp: string
  inode: string
  turns: readonly Turn[]
  from: number
  end: number
  about: SessionSummary | null
}

/** What was said in all conversations with agents on this computer. It follows them: only what is new is read. Everything here waits for the disk, so it runs in a thread. */
export class ChatIndex {
  private readonly db: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()
  /** Conversations that changed and were not read yet. */
  left = 0

  constructor(file: string) {
    this.db = openRemade(file, { version: VERSION, tables: TABLES })
    this.db.function('holds', { deterministic: true }, (text, words) => Number((JSON.parse(words as string) as string[]).every((word) => folded(text as string).includes(word))))
  }

  close(): void {
    this.statements.clear()
    this.db.close()
  }

  /** Brings it up to date. The conversations written last are read first. */
  async refresh({ roots, projects }: Places): Promise<void> {
    // At least one, as long as nobody knows how many.
    this.left = 1
    const files = await sessionFiles(roots, 0)
    const known = new Map((this.sql('SELECT no, path, root, stamp, inode, read FROM chats').all() as unknown as ChatRow[]).map((row) => [row.path, row]))
    const changed = files.filter((file) => known.get(file.path)?.stamp !== stampOf(file))
    this.left = changed.length
    this.forgetGone(known, new Set(files.map((file) => file.path)))
    await mapLimit(changed, READERS, async (file) => {
      await this.readFile(file, known.get(file.path)).catch((e: unknown) => logWarn(`searching ${file.path}: ${reason(e)}`))
      this.left--
    })
    for (const root of projects) this.readProject(root)
  }

  /** The conversations with a turn that has every word, the last written first. */
  search(projects: readonly string[], { query, agent, since, folder, limit }: Question): ChatHit[] {
    const words = wordsOf(query)
    if (words.length === 0) return []
    const isLong = (word: string): boolean => [...word].length >= SHORTEST
    const [long, short] = [words.filter(isLong), words.filter((word) => !isLong(word))]
    const where = [...(long.length ? ['id IN (SELECT rowid FROM words WHERE words MATCH ?)'] : []), ...(short.length ? ['holds(text, ?)'] : [])].join(' AND ')
    const wanted = [...(long.length ? [long.map((word) => `"${word.replaceAll('"', '""')}"`).join(' AND ')] : []), ...(short.length ? [JSON.stringify(short)] : [])]
    const rows = this.sql(`
      SELECT c.about, c.root, m.count, t.text, t.user FROM (SELECT chat, count(*) AS count, min(id) AS first FROM turns WHERE ${where} GROUP BY chat) m
      JOIN chats c ON c.no = m.chat JOIN turns t ON t.id = m.first
      WHERE c.about IS NOT NULL AND c.updated >= ? AND (c.root IS NULL OR c.root IN (SELECT value FROM json_each(?))) ORDER BY c.updated DESC
    `).iterate(...wanted, since ?? 0, JSON.stringify(projects)) as Iterable<{ about: string; root: string | null; count: number; text: string; user: number }>
    const hits: ChatHit[] = []
    for (const { about, root, count, text, user } of rows) {
      const session = JSON.parse(about) as SessionSummary
      if ((agent && session.agent !== agent) || (folder && !SessionSummary.inside(session, folder))) continue
      hits.push({ session, kept: root === null ? null : { root, id: session.id }, snippet: snippet(text, words[0]!, SNIPPET), user: user === 1, count })
      if (hits.length >= (limit || 50)) break
    }
    return hits
  }

  private async readFile(file: SessionFile, known: ChatRow | undefined): Promise<void> {
    // A file only grows; another one in its place is read from its start.
    const from = known && known.inode === String(file.inode) && known.read <= file.size ? known.read : 0
    const { turns, end } = await readRecord(file, from)
    this.write({ path: file.path, root: null, stamp: stampOf(file), inode: String(file.inode), turns, from, end, about: await summaryOf(file) }, file.agent === 'claude')
  }

  /** The sessions in the database of a project whose conversations no agent has on record here. */
  private readProject(root: string): void {
    const file = path.join(root, '.cosmo', 'runs', SESSIONS)
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return
    try {
      const recorded = new Set((this.sql("SELECT json_extract(about, '$.id') AS id FROM chats WHERE root IS NULL AND about IS NOT NULL").all() as { id: string }[]).map(({ id }) => id))
      const known = new Map((this.sql('SELECT no, path, root, stamp, inode, read FROM chats WHERE root = ?').all(root) as unknown as ChatRow[]).map((row) => [row.path, row]))
      lookInto(file, (db) => {
        const record = db.prepare('SELECT no, id, written, record FROM sessions WHERE no = ?')
        for (const { no, id, written, conversation } of db.prepare("SELECT no, id, written, json_extract(record, '$.session') AS conversation FROM sessions").all() as unknown as (KeptRow & { conversation: string | null })[]) {
          const at = `${file}#${id}`
          if (conversation !== null && recorded.has(conversation)) continue
          const before = known.get(at)
          known.delete(at)
          if (before?.stamp === String(written)) continue
          this.write({ path: at, root, stamp: String(written), inode: '', from: 0, end: 0, ...readKept(db, record.get(no) as unknown as KeptRow, at) }, false)
        }
      })
      // Those that were removed, and those whose agent has a record now.
      this.forget([...known.values()])
    } catch (e) {
      logWarn(`searching ${file}: ${reason(e)}`)
    }
  }

  /** `joins`: a reply that was cut by the last look goes on with the first of these turns. */
  private write({ path, root, stamp, inode, turns, from, end, about }: Read, joins: boolean): void {
    transaction(this.db, () => {
      const row = this.sql('SELECT no, read FROM chats WHERE path = ?').get(path) as { no: number; read: number } | undefined
      // Another Cosmo read it meanwhile.
      if (from > 0 && row?.read !== from) return
      const all = [...turns]
      if (row && from === 0) this.forgetTurns('SELECT id FROM turns WHERE chat = ?', row.no)
      if (row && from > 0 && joins && all[0]?.user === false) {
        const last = this.sql('SELECT id, user, text FROM turns WHERE chat = ? ORDER BY id DESC LIMIT 1').get(row.no) as { id: number; user: number; text: string } | undefined
        if (last?.user === 0) {
          this.forgetTurns('SELECT ?', last.id)
          all[0] = { user: false, text: `${last.text}\n\n${all[0].text}` }
        }
      }
      const put = `INSERT INTO chats (path, root, stamp, inode, read, updated, about) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (path) DO UPDATE SET root = excluded.root, stamp = excluded.stamp, inode = excluded.inode, read = excluded.read, updated = excluded.updated, about = excluded.about RETURNING no`
      const { no } = this.sql(put).get(path, root, stamp, inode, end, about?.updated ?? 0, about && JSON.stringify(about)) as { no: number }
      for (const { user, text } of all) {
        const { id } = this.sql('INSERT INTO turns (chat, user, text) VALUES (?, ?, ?) RETURNING id').get(no, Number(user), text) as { id: number }
        change(this.sql('INSERT INTO words (rowid, text) VALUES (?, ?)'), id, folded(text))
      }
    })
  }

  /** What is not on the disk any more is not to be found here either. */
  private forgetGone(known: ReadonlyMap<string, ChatRow>, listed: ReadonlySet<string>): void {
    this.forget([...known.values()].filter(({ path: at, root }) => !listed.has(at) && !fs.existsSync(root === null ? at : at.slice(0, at.lastIndexOf('#')))))
  }

  private forget(rows: readonly ChatRow[]): void {
    if (rows.length === 0) return
    transaction(this.db, () => {
      for (const { no } of rows) {
        this.forgetTurns('SELECT id FROM turns WHERE chat = ?', no)
        change(this.sql('DELETE FROM chats WHERE no = ?'), no)
      }
    })
  }

  private forgetTurns(which: string, of: number): void {
    change(this.sql(`DELETE FROM words WHERE rowid IN (${which})`), of)
    change(this.sql(`DELETE FROM turns WHERE id IN (${which})`), of)
  }

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text)
    if (!statement) this.statements.set(text, (statement = this.db.prepare(text)))
    return statement
  }
}

const stampOf = ({ inode, size, modified }: SessionFile): string => `${inode}:${size}:${modified}`

/** `text` around the first `word` (as `wordsOf` gives it), on one line. */
export function snippet(text: string, word: string, width: number): string {
  const flat = text.trim().replace(/\s+/g, ' ')
  const start = Math.max(0, folded(flat).indexOf(word) - Math.floor(width / 3))
  return (start > 0 ? '…' : '') + clip(flat.slice(start), width)
}
