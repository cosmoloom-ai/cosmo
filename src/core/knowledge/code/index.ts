import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { walk } from '../../files/walk'
import { mapLimit } from '../../util/async'
import { change, transaction } from '../../util/sqlite'
import { openIndex } from './database'
import { type CodeSymbol, extract, partsOf } from './extract'
import { type CodeLinks, type Import, linksOf } from './links'
import { languageOf, type SymbolKind } from './languages'
import { isTest, Resolver, subjectOf } from './resolve'

export { isTest, subjectOf } from './resolve'

/** Generated code and data: nobody looks for a thing in there. */
const MAX_BYTES = 512 * 1024
const MAX_FILES = 30_000
/** Files read at once, and those written in one go. */
const READERS = 16
const BATCH = 200
/** Words of a question that are looked for. */
const MOST_TERMS = 48

/** A file as the index knows it. */
export interface FileView {
  path: string
  lines: number
  symbols: CodeSymbol[]
  /** Files of the project it uses, and those that use it. */
  uses: string[]
  used_by: string[]
  tests: string[]
}

export interface SymbolHit extends CodeSymbol {
  path: string
}

interface FileRow {
  id: number
  path: string
  mtime: number
  size: number
  hash: string
  lines: number
}

interface Read {
  path: string
  mtime: number
  size: number
  hash: string
  text: string
}

/**
 * What is where in the code of one folder: symbols, imports and words, read with parsers and without a model. It follows the files: `refresh`
 * reads what changed since the last time and nothing else. Everything here waits for the disk or the processor, so it runs in a worker.
 */
export class CodeIndex {
  private readonly db: DatabaseSync
  private readonly statements = new Map<string, StatementSync>()

  constructor(
    readonly root: string,
    file: string
  ) {
    this.db = openIndex(file)
  }

  close(): void {
    this.statements.clear()
    this.db.close()
  }

  /** Bring it up to date with the folder. Returns how many files were read anew, and how many are gone. */
  async refresh(): Promise<{ read: number; gone: number; files: number }> {
    const known = new Map((this.sql('SELECT * FROM files').all() as unknown as FileRow[]).map((row) => [row.path, row]))
    const seen: string[] = []
    await walk(this.root, {}, (rel, entry) => {
      if (entry.isFile() && languageOf(rel)) seen.push(rel)
      return seen.length < MAX_FILES
    })
    const changed = (await mapLimit(seen, READERS, async (rel) => {
      const stat = await fsp.stat(path.join(this.root, rel)).catch(() => null)
      if (!stat) return null
      const row = known.get(rel)
      const same = row !== undefined && row.mtime === stat.mtimeMs && row.size === stat.size
      return same ? null : { path: rel, mtime: stat.mtimeMs, size: stat.size }
    })).filter((file) => file !== null)

    let read = 0
    let isNew = false
    const touched: string[] = []
    for (let at = 0; at < changed.length; at += BATCH) {
      const batch = await mapLimit(changed.slice(at, at + BATCH), READERS, async (file): Promise<Read | null> => {
        const text = file.size > MAX_BYTES ? '' : await fsp.readFile(path.join(this.root, file.path), 'utf8').catch(() => null)
        return text === null ? null : { ...file, text, hash: hashOf(text) }
      })
      transaction(this.db, () => {
        for (const file of batch) {
          if (!file) continue
          // Not what was known at the start: another Cosmo may look at the same folder.
          const row = this.rowOf(file.path)
          // Written again with the same content: a checkout, a formatter.
          if (row?.hash === file.hash) {
            change(this.sql('UPDATE files SET mtime = ?, size = ? WHERE id = ?'), file.mtime, file.size, row.id)
            continue
          }
          this.write(file, row)
          read++
          isNew ||= !row
          touched.push(file.path)
        }
      })
    }
    const here = new Set(seen)
    const gone = [...known.values()].filter((row) => !here.has(row.path))
    if (gone.length > 0) {
      transaction(this.db, () => {
        for (const { path } of gone) {
          const row = this.rowOf(path)
          if (row) this.forget(row.id)
        }
      })
    }
    // With other files there, an import can mean another one.
    if (touched.length > 0 || gone.length > 0) this.resolveImports(here, isNew || gone.length > 0 ? null : touched)
    return { read, gone: gone.length, files: seen.length }
  }

  /** Symbols with one of these names, whole or as their beginning; the exact ones first, and those of tests last. */
  symbols(names: readonly string[], limit: number): SymbolHit[] {
    const hits = new Map<string, SymbolHit>()
    const add = (rows: unknown[]): void => {
      for (const row of rows as SymbolHit[]) hits.set(`${row.path}:${row.line}:${row.name}`, row)
    }
    const from = 'SELECT f.path, s.name, s.kind, s.line, s.end, s.signature, s.parent FROM symbols s JOIN files f ON f.id = s.file WHERE'
    for (const name of names) add(this.sql(`${from} s.name = ? LIMIT 40`).all(name))
    if (hits.size === 0) for (const name of names) if (name.length > 2) add(this.sql(`${from} s.name LIKE ? ESCAPE '\\' LIMIT 40`).all(`${name.replace(/[\\%_]/g, '\\$&')}%`))
    return [...hits.values()].sort((a, b) => Number(isTest(a.path)) - Number(isTest(b.path)) || Number(a.kind === 'heading') - Number(b.kind === 'heading')).slice(0, limit)
  }

  /** The files that have most to do with a text, by their paths, their symbols and their words. */
  relevant(text: string, limit: number): { path: string; score: number }[] {
    const terms = termsOf(text)
    if (terms.length === 0) return []
    const rows = this.sql('SELECT rowid AS id, bm25(words, 6.0, 4.0, 1.0) AS rank FROM words WHERE words MATCH ? ORDER BY rank LIMIT ?').all(terms.map((term) => `"${term}"`).join(' OR '), limit)
    return (rows as { id: number; rank: number }[]).map(({ id, rank }) => ({ path: this.pathOf(id), score: -rank }))
  }

  /** The files a path or a file name in a text means. */
  named(names: readonly string[]): string[] {
    const found = new Set<string>()
    for (const name of names) {
      const rel = name.replaceAll('\\', '/').replace(/^\.\//, '').replace(/:\d+(-\d+)?$/, '')
      const rows = this.sql("SELECT path FROM files WHERE path = ? OR path LIKE ? ESCAPE '\\' ORDER BY length(path) LIMIT 3").all(rel, `%/${rel.replace(/[\\%_]/g, '\\$&')}`) as { path: string }[]
      const exact = rows.find((row) => row.path === rel)
      // With several of that name it is not clear which.
      if (exact) found.add(exact.path)
      else if (rows.length === 1) found.add(rows[0]!.path)
    }
    return [...found]
  }

  file(rel: string): FileView | null {
    const row = this.sql('SELECT * FROM files WHERE path = ?').get(rel) as unknown as FileRow | undefined
    if (!row) return null
    const paths = (rows: unknown[]): string[] => (rows as { path: string }[]).map((one) => one.path)
    const folder = `${path.posix.dirname(rel)}/`
    const usedBy = paths(this.sql('SELECT DISTINCT f.path FROM imports i JOIN files f ON f.id = i.file WHERE i.target IN (?, ?) AND f.path <> ? ORDER BY f.path LIMIT 200').all(rel, folder, rel))
    return {
      path: rel,
      lines: row.lines,
      symbols: this.sql('SELECT name, kind, line, end, signature, parent FROM symbols WHERE file = ? ORDER BY line').all(row.id) as unknown as CodeSymbol[],
      uses: paths(this.sql('SELECT DISTINCT target AS path FROM imports WHERE file = ? AND target IS NOT NULL ORDER BY target').all(row.id)),
      used_by: usedBy.filter((file) => !isTest(file)),
      tests: isTest(rel) ? [] : this.testsOf(rel, usedBy.filter(isTest))
    }
  }

  /** The files written after a moment (Unix milliseconds), the last one first. */
  changedSince(at: number, limit: number): string[] {
    return (this.sql('SELECT path FROM files WHERE mtime > ? ORDER BY mtime DESC LIMIT ?').all(at, limit) as { path: string }[]).map((row) => row.path)
  }

  /** What each file holds now, to tell later whether it changed; null: it is not there. */
  hashes(paths: readonly string[]): (string | null)[] {
    return paths.map((rel) => (this.sql('SELECT hash FROM files WHERE path = ?').get(rel) as { hash: string } | undefined)?.hash ?? null)
  }

  /** What the code says about boxes that each name some of it, by paths and patterns. */
  links(boxes: readonly (readonly string[])[]): CodeLinks {
    const files = (this.sql('SELECT path FROM files ORDER BY path').all() as { path: string }[]).map((row) => row.path)
    const imports = this.sql('SELECT DISTINCT f.path AS "from", i.target AS "to" FROM imports i JOIN files f ON f.id = i.file WHERE i.target IS NOT NULL ORDER BY f.path').all() as unknown as Import[]
    const isCode = (file: string): boolean => this.sql("SELECT 1 FROM symbols s JOIN files f ON f.id = s.file WHERE f.path = ? AND s.kind <> 'heading' LIMIT 1").get(file) !== undefined
    return linksOf(boxes, files, imports, isCode)
  }

  /** The tests that are named after a file, then those that use it. */
  private testsOf(rel: string, using: string[]): string[] {
    const subject = subjectOf(rel)
    const named = subject.length < 3 ? [] : (this.sql('SELECT path FROM files WHERE path LIKE ?').all(`%${subject}%`) as { path: string }[]).map((row) => row.path).filter((file) => isTest(file) && subjectOf(file) === subject)
    return [...new Set([...named, ...using])]
  }

  private rowOf(path: string): { id: number; hash: string } | undefined {
    return this.sql('SELECT id, hash FROM files WHERE path = ?').get(path) as { id: number; hash: string } | undefined
  }

  private write(file: Read, before: { id: number } | undefined): void {
    if (before) this.forget(before.id)
    const { symbols, imports, words } = extract(file.path, isMinified(file.text) ? '' : file.text)
    const lines = file.text ? file.text.split('\n').length - Number(file.text.endsWith('\n')) : 0
    const { lastInsertRowid: id } = this.sql('INSERT INTO files (path, mtime, size, hash, lines) VALUES (?, ?, ?, ?, ?)').run(file.path, file.mtime, file.size, file.hash, lines)
    const symbol = this.sql('INSERT INTO symbols (file, name, kind, line, end, signature, parent) VALUES (?, ?, ?, ?, ?, ?, ?)')
    for (const one of symbols) symbol.run(id, one.name, one.kind, one.line, one.end, one.signature, one.parent)
    const link = this.sql('INSERT INTO imports (file, spec) VALUES (?, ?)')
    for (const spec of imports) link.run(id, spec)
    const names = symbols.flatMap(({ name }) => [name, ...partsOf(name)]).join(' ')
    change(this.sql('INSERT INTO words (rowid, path, names, body) VALUES (?, ?, ?, ?)'), id, [file.path, ...partsOf(file.path)].join(' '), names, words)
  }

  private forget(id: number): void {
    change(this.sql('DELETE FROM words WHERE rowid = ?'), id)
    change(this.sql('DELETE FROM files WHERE id = ?'), id)
  }

  /** `only`: the files whose imports are new; null: all. */
  private resolveImports(files: ReadonlySet<string>, only: string[] | null): void {
    const resolver = new Resolver(files)
    const wanted = only && new Set(only)
    const update = this.sql('UPDATE imports SET target = ? WHERE rowid = ?')
    transaction(this.db, () => {
      const rows = this.sql('SELECT i.rowid AS id, f.path, i.spec, i.target FROM imports i JOIN files f ON f.id = i.file').all() as { id: number; path: string; spec: string; target: string | null }[]
      for (const { id, path: from, spec, target } of rows) {
        if (wanted && !wanted.has(from)) continue
        const now = resolver.resolve(from, spec, languageOf(from)!.id)
        if (now !== target) change(update, now, id)
      }
    })
  }

  private pathOf(id: number): string {
    return (this.sql('SELECT path FROM files WHERE id = ?').get(id) as { path: string }).path
  }

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text)
    if (!statement) this.statements.set(text, (statement = this.db.prepare(text)))
    return statement
  }
}

export type { CodeSymbol, SymbolKind }

const hashOf = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 16)

/** Few lines, each very long. */
const isMinified = (text: string): boolean => text.length > 20_000 && text.length / (text.split('\n', 2000).length || 1) > 400

/** The words of a question worth looking for; the ones every text has say nothing. */
export function termsOf(text: string): string[] {
  const terms = new Set<string>()
  for (const [word] of text.matchAll(/[\p{L}_][\p{L}\p{N}_]{2,60}/gu)) {
    for (const term of [word.toLowerCase(), ...partsOf(word)]) if (term.length > 2 && !COMMON.has(term)) terms.add(term)
    if (terms.size >= MOST_TERMS) break
  }
  return [...terms].slice(0, MOST_TERMS)
}

const COMMON = new Set(
  ('the and for with that this from into are was not but all any can has have its you your should must will when then than there their them they which what where who how why use used using make made only also each other more most such these those ' +
    'add new file files code work task change changes please need needs like just do does done done after before same own one two both here now out over under between about them it is in on of to as at by or if be an ' +
    'bir bu için ile ve veya ama değil olarak gibi daha sonra önce her tüm yeni dosya kod yap yapılsın olsun olan').split(' ')
)
