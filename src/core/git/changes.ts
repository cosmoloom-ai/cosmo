import fs from 'node:fs'
import path from 'node:path'
import { mapLimit } from '../util/async'
import { readBounded, safeRev } from './read'

export interface FileChange {
  /** git's two letters, index then working tree: ` M`, `A `, `R `, `UU`, `??`. */
  code: string
  path: string
  /** Where a renamed or copied file was. */
  old_path: string | null
}

export const FileChange = {
  staged: ({ code }: FileChange): boolean => code[0] !== ' ' && code[0] !== '?',
  /** The letter shown for it; `U` for an untracked file. */
  glyph: ({ code }: FileChange): string => (code === '??' ? 'U' : (code.trim()[0] ?? ' '))
}

/** A change with its lines; a binary file has none. */
export interface ChangedFile extends FileChange {
  added: number
  removed: number
}

/** A checkout in one look. */
export interface CheckoutState {
  /** HEAD's commit; null before the first one. */
  head: string | null
  /** null: detached. */
  branch: string | null
  upstream: string | null
  /** Commits the upstream does not have, and we do not have; null when there is no upstream to compare with. */
  ahead: number | null
  behind: number | null
  changes: FileChange[]
}

/**
 * Branch, upstream and uncommitted changes, by one git process. `untracked`: `all` lists each untracked file, `normal`
 * a folder of them once (much cheaper with a build folder nobody ignored). `ignored` adds what is ignored, as `!!`.
 */
export async function checkoutState(dir: string, { untracked = 'all', ignored = false }: { untracked?: 'all' | 'normal'; ignored?: boolean } = {}): Promise<CheckoutState> {
  const options = ['--porcelain=v2', '--branch', '-z', '--find-renames', `--untracked-files=${untracked}`, ...(ignored ? ['--ignored'] : [])]
  return parseState(await readBounded(dir, ['status', ...options]))
}

function parseState(out: string): CheckoutState {
  const state: CheckoutState = { head: null, branch: null, upstream: null, ahead: null, behind: null, changes: [] }
  const entries = out.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const kind = entry[0]
    if (kind === '#') readHeader(state, entry)
    else if (kind === '?' || kind === '!') state.changes.push({ code: kind + kind, path: entry.slice(2), old_path: null })
    else if (kind && FIELDS_BEFORE_PATH[kind]) {
      const code = entry.slice(2, 4).replaceAll('.', ' ')
      state.changes.push({ code, path: afterFields(entry, FIELDS_BEFORE_PATH[kind]), old_path: kind === '2' ? entries[++i]! : null })
    }
  }
  return state
}

/** Changed, renamed and unmerged entries: `<kind> <XY> <sub> <modes…> <hashes…> <path>`. */
const FIELDS_BEFORE_PATH: Record<string, number> = { 1: 8, 2: 9, u: 10 }

function afterFields(entry: string, count: number): string {
  let at = 0
  for (let n = 0; n < count; n++) at = entry.indexOf(' ', at) + 1
  return entry.slice(at)
}

function readHeader(state: CheckoutState, header: string): void {
  const [, name, ...rest] = header.split(' ')
  const value = rest.join(' ')
  if (name === 'branch.oid') state.head = value === '(initial)' ? null : value
  else if (name === 'branch.head') state.branch = value === '(detached)' ? null : value
  else if (name === 'branch.upstream') state.upstream = value
  else if (name === 'branch.ab') [state.ahead, state.behind] = rest.map((n) => Math.abs(Number(n))) as [number, number]
}

/** Every uncommitted path, each untracked file on its own. */
export const status = async (dir: string): Promise<FileChange[]> => (await checkoutState(dir)).changes

/** Cosmo's own folder in a workspace, which may be a folder inside the repository: never part of what an agent changed. */
export const isCosmoState = (file: string): boolean => file.split('/').includes('.cosmo')

/**
 * What changed in a checkout since `since` (committed or not), or what is not committed when it is null, with the lines
 * of each file; without Cosmo's own files.
 */
export async function sessionChanges(dir: string, since: string | null): Promise<ChangedFile[]> {
  const state = checkoutState(dir)
  const compared = since === null ? uncommitted(dir, await state) : diffFiles(dir, [safeRev(since)])
  const [{ changes }, tracked] = await Promise.all([state, compared])
  const untracked = changes.filter((c) => c.code === '??')
  const lines = await untrackedLines(dir, untracked.map((c) => c.path))
  const all = [...tracked, ...untracked.map((c, i) => ({ ...c, added: lines[i]!, removed: 0 }))]
  return all.filter((c) => !isCosmoState(c.path))
}

/** The changes `git status` found, with their lines against HEAD (before the first commit: what is staged). */
async function uncommitted(dir: string, { head, changes }: CheckoutState): Promise<ChangedFile[]> {
  const tracked = changes.filter((c) => c.code !== '??')
  if (tracked.length === 0) return []
  const counted = new Map((await diffFiles(dir, [head ? 'HEAD' : '--cached'])).map((f) => [f.path, f]))
  return tracked.map((c) => ({ ...c, added: counted.get(c.path)?.added ?? 0, removed: counted.get(c.path)?.removed ?? 0 }))
}

const diffFiles = async (dir: string, what: string[]): Promise<ChangedFile[]> => parseFiles(await readBounded(dir, ['diff', '--raw', '--numstat', '-z', '-M', ...what, '--']))

/** What `--raw --numstat -z` prints: first every file with its letter, then every file with its lines. */
export function parseFiles(out: string): ChangedFile[] {
  const files = new Map<string, ChangedFile>()
  const tokens = out.split('\0')
  let at = 0
  while (at < tokens.length) {
    const token = tokens[at++]!.replace(/^\n+/, '')
    const raw = /^:.* ([A-Z])\d*$/.exec(token)
    if (raw) {
      const moved = raw[1] === 'R' || raw[1] === 'C' ? tokens[at++]! : null
      const file = tokens[at++]!
      files.set(file, { code: `${raw[1]} `, path: file, old_path: moved, added: 0, removed: 0 })
      continue
    }
    const counts = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(token)
    if (!counts) continue
    // A renamed file's two paths follow.
    const file = files.get(counts[3] || (tokens[(at += 2) - 1] ?? ''))
    if (file) [file.added, file.removed] = [Number(counts[1]) || 0, Number(counts[2]) || 0]
  }
  return [...files.values()]
}

/** Past these an untracked file counts no lines: a build folder nobody ignored has thousands, some large. */
const COUNTED_FILES = 1000
const COUNTED_BYTES = 1 << 20

const counted = new Map<string, { stamp: string; lines: number }>()

/** The lines of untracked files; each is read again only when it changed. */
export function untrackedLines(dir: string, files: string[]): Promise<number[]> {
  if (counted.size > 4 * COUNTED_FILES) counted.clear()
  return mapLimit(files, 16, async (rel, i) => {
    if (i >= COUNTED_FILES) return 0
    const file = path.join(dir, rel)
    try {
      const stat = await fs.promises.stat(file)
      if (!stat.isFile() || stat.size > COUNTED_BYTES) return 0
      const stamp = `${stat.mtimeMs} ${stat.size}`
      const known = counted.get(file)
      if (known?.stamp === stamp) return known.lines
      const lines = countLines(await fs.promises.readFile(file))
      counted.set(file, { stamp, lines })
      return lines
    } catch {
      return 0
    }
  })
}

function countLines(bytes: Buffer): number {
  if (isBinary(bytes)) return 0
  let lines = bytes.length > 0 && bytes.at(-1) !== 10 ? 1 : 0
  for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) lines++
  return lines
}

/** As git tells: a zero byte near the start. */
export const isBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, 8000).includes(0)
