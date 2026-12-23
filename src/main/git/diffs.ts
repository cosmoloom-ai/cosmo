import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { isImagePath, parseDiff, readFile, showBytes } from '../../core/git'
import { isBinary } from '../../core/git/changes'
import { type Between, filePatch } from '../../core/review/parts'
import type { DiffKey, FileDiff } from '../../shared/review'
import { text } from '../text'
import type { Git } from './index'

/** Longer diffs are not shown: a dump, a bundle. In characters. */
const LONGEST = 12_000_000
const LARGEST_PICTURE = 25 << 20
/** Such files come and go as a whole: single hunks of them cannot be applied. */
const WHOLE = /^(new file mode|deleted file mode|rename from|copy from|similarity index) /m

const stampOf = (patch: string | Buffer): string => createHash('sha1').update(patch).digest('base64url').slice(0, 16)

/** Thrown when what the user picked lines in is not what is there any more. */
export const movedOn = (): Error => Object.assign(new Error(text('review.moved')), { kind: 'moved' })

/** One file's changes. */
export class DiffReader {
  constructor(private readonly git: Git) {}

  /** What the file's diff compares now. */
  async between({ root, cwd, part, against }: DiffKey): Promise<Between> {
    if (against !== null) return { rev: against }
    const { since } = part === 'committed' ? await this.git.changes.look({ root, cwd }) : { since: null }
    return { part: part === 'conflict' ? 'changed' : part, since }
  }

  async diff(key: DiffKey): Promise<FileDiff> {
    const top = this.git.checkouts.top(key.cwd)
    const { authors, lines: written } = this.git.authors.of(key.root, top)
    const base = { path: key.path, old_path: key.old_path, picture: isImagePath(key.path), marks: null, authors, partial: false }
    if (key.code === '??') return { ...base, ...(await newFile(top, key.path)) }
    const patch = await filePatch(top, key, await this.between(key))
    const stamp = stampOf(patch)
    if (patch.length > LONGEST) return { ...base, kind: 'large', lines: [], stamp }
    const lines = parseDiff(Buffer.from(patch, 'latin1').toString('utf8'))
    if (lines.some(({ kind, text: line }) => kind === 'meta' && /^(Binary files .* differ|GIT binary patch)$/.test(line))) return { ...base, kind: 'binary', lines: [], stamp }
    if (!lines.some(({ kind }) => kind === 'hunk')) return { ...base, kind: 'same', lines, stamp }
    const marks = written.isEmpty() ? null : written.mark(key.path, lines).map((run) => (run === null ? -1 : authors.findIndex((author) => author.run === run)))
    const partial = key.against === null && (key.part === 'staged' || key.part === 'changed') && !WHOLE.test(patch.slice(0, patch.indexOf('\n@@')))
    return { ...base, kind: 'text', lines, stamp, marks: marks?.some((mark) => mark >= 0) ? marks : null, partial }
  }

  /** The patch the user picked lines in; throws when the file changed since. */
  async patch(key: DiffKey, stamp: string): Promise<string> {
    const patch = await filePatch(this.git.checkouts.top(key.cwd), key, await this.between(key))
    if (stampOf(patch) !== stamp) throw movedOn()
    return patch
  }

  /** The lines of the file as the diff's new side has it, to show what lies between the hunks. */
  async lines(key: DiffKey): Promise<string[] | null> {
    const top = this.git.checkouts.top(key.cwd)
    const content = key.part === 'changed' || key.part === 'conflict' || key.against !== null ? await readFile(top, key.path) : textOf(await showBytes(top, key.part === 'staged' ? ':0' : 'HEAD', key.path))
    if (content === null) return null
    const lines = content.split('\n')
    if (lines.at(-1) === '') lines.pop()
    return lines
  }

  /** A picture as it was, or as it is; null when there is none on that side. */
  async picture(key: DiffKey, side: 'old' | 'new'): Promise<Uint8Array | null> {
    const top = this.git.checkouts.top(key.cwd)
    const between = await this.between(key)
    const old = key.old_path ?? key.path
    const [before, after] = 'rev' in between ? [between.rev, null] : ({ staged: ['HEAD', ':0'], changed: [':0', null], committed: [between.since ?? 'HEAD', 'HEAD'] } as const)[between.part]
    if (side === 'old') return key.code === '??' ? null : bounded(await showBytes(top, before, old))
    if (after !== null) return bounded(await showBytes(top, after, key.path))
    const file = path.join(top, key.path)
    const stat = await fsp.stat(file).catch(() => null)
    return stat?.isFile() && stat.size <= LARGEST_PICTURE ? fsp.readFile(file) : null
  }
}

const bounded = (bytes: Buffer | null): Buffer | null => (bytes && bytes.length <= LARGEST_PICTURE ? bytes : null)
const textOf = (bytes: Buffer | null): string | null => (bytes && !isBinary(bytes) ? bytes.toString('utf8').replaceAll('\r\n', '\n') : null)

/** An untracked file: all of it is new. */
async function newFile(top: string, file: string): Promise<Pick<FileDiff, 'kind' | 'lines' | 'stamp'>> {
  const at = path.join(top, file)
  const stat = await fsp.lstat(at)
  if (stat.isSymbolicLink()) return { kind: 'text', lines: [{ kind: 'added', old_no: null, new_no: 1, text: await fsp.readlink(at) }], stamp: String(stat.mtimeMs) }
  if (!stat.isFile()) return { kind: 'same', lines: [], stamp: '' }
  if (stat.size > LONGEST) return { kind: 'large', lines: [], stamp: String(stat.mtimeMs) }
  const bytes = await fsp.readFile(at)
  const stamp = stampOf(bytes)
  if (isBinary(bytes)) return { kind: 'binary', lines: [], stamp }
  const lines = bytes.toString('utf8').split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return { kind: lines.length ? 'text' : 'same', lines: lines.map((line, i) => ({ kind: 'added', old_no: null, new_no: i + 1, text: line })), stamp }
}
