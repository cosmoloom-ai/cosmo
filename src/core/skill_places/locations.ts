import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type SkillFile, writeFiles } from '../skills/files'
import { validName } from '../skills/skill'
import { mapLimit } from '../util/async'
import { samePath } from '../util/paths'
import { walk } from '../util/walk'

const WINDOWS = process.platform === 'win32'

/** One skill's place in one folder: reading what is there, and putting a copy or a link there. */

interface FileState {
  /** SHA-256 of what it holds; a word instead for a link or a file that cannot be read, which match no file of Cosmo's. */
  digest: string
  executable: boolean
}

/** What is at a skill's place now. */
export type Found =
  | { kind: 'nothing' }
  | { kind: 'link'; text: string; real: string | null }
  | { kind: 'folder'; files: Map<string, FileState> }
  /** A plain file, or something that cannot be read. */
  | { kind: 'other' }

/** What the desktop leaves in every folder it shows; it changes nothing about a skill. */
const LITTER = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])

export async function look(place: string): Promise<Found> {
  try {
    const stat = await fs.lstat(place)
    if (stat.isSymbolicLink()) return { kind: 'link', text: await fs.readlink(place), real: await realOrNull(place) }
    return stat.isDirectory() ? { kind: 'folder', files: await filesIn(place) } : { kind: 'other' }
  } catch (e) {
    return { kind: ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code!) ? 'nothing' : 'other' }
  }
}

export const realOrNull = (place: string): Promise<string | null> => fs.realpath(place).catch(() => null)

async function filesIn(folder: string): Promise<Map<string, FileState>> {
  const files = await walk(folder, (name) => LITTER.has(name))
  return new Map(await mapLimit(files, 8, async ({ path: file, entry }): Promise<[string, FileState]> => [file, await stateOf(path.join(folder, file), entry)]))
}

async function stateOf(file: string, entry: Dirent): Promise<FileState> {
  if (!entry.isFile()) return { digest: 'no file', executable: false }
  try {
    const [data, { mode }] = await Promise.all([fs.readFile(file), fs.stat(file)])
    return { digest: sha256(data), executable: (mode & 0o111) !== 0 }
  } catch {
    return { digest: 'unreadable', executable: false }
  }
}

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

/** Tells whether something changed between two looks. */
export const fingerprint = (found: Found): string => sha256(JSON.stringify(found, (_, v: unknown) => (v instanceof Map ? [...v] : v)))

export const statesOf = (files: readonly SkillFile[]): Map<string, FileState> =>
  new Map(files.map(({ path: file, data, executable }) => [file, { digest: sha256(data), executable }]))

/** The digests of a skill's files, as the ledger keeps them. */
export const digestsOf = (files: ReadonlyMap<string, FileState>): Map<string, string> => new Map([...files].map(([file, { digest }]) => [file, digest]))

/** A folder beside what Cosmo would put there: exactly that, only files Cosmo placed and nobody changed (an older version), or changed. */
export function compare(have: ReadonlyMap<string, FileState>, want: ReadonlyMap<string, FileState>, placed: ReadonlyMap<string, string>): 'same' | 'ours' | 'changed' {
  let isSame = have.size === want.size
  for (const [file, state] of have) {
    const wanted = want.get(file)
    const matches = wanted?.digest === state.digest
    if (!matches && placed.get(file) !== state.digest) return 'changed'
    if (!matches || (wanted.executable && !state.executable && !WINDOWS)) isSame = false
  }
  return isSame ? 'same' : 'ours'
}

/** Whether a link at `place` leads to `target`; one whose target is not there yet, by what it says. */
export async function leadsTo(link: Extract<Found, { kind: 'link' }>, place: string, target: string): Promise<boolean> {
  const real = await realOrNull(target)
  if (real !== null) return link.real === real
  return link.real === null && samePath(path.resolve(path.dirname(place), link.text), target)
}

/**
 * Link `place` to `target`. With `isRelative` (in a project) the link holds the way from its own folder, so that it still works when the
 * project is moved or cloned; not where a folder on the way is itself a link, which would send `..` elsewhere. A junction (Windows, where
 * links need rights a user may not have) always holds the whole path.
 */
export async function link(place: string, target: string, isRelative: boolean): Promise<void> {
  const folder = path.dirname(place)
  await fs.mkdir(folder, { recursive: true })
  if (WINDOWS) return fs.symlink(target, place, 'junction')
  const way = path.relative(folder, target)
  const works = isRelative && (await realOrNull(path.resolve(await fs.realpath(folder), way))) === (await fs.realpath(target))
  await fs.symlink(works ? way : target, place)
}

/** Make `place`, where Cosmo has a copy or nothing, hold exactly `files`. */
export async function copy(place: string, files: readonly SkillFile[], found: Found): Promise<void> {
  const wanted = new Set(files.map((file) => file.path))
  const dropped = found.kind === 'folder' ? [...found.files.keys()].filter((file) => !wanted.has(file)) : []
  await mapLimit(dropped, 8, (file) => fs.rm(path.join(place, file), { force: true }))
  await writeFiles(place, files)
}

/**
 * Take away what is at `place`: a link (never what it leads to), a folder or a file. A path whose last part cannot name a skill is refused,
 * so that a bad name never clears the folder above.
 */
export async function clear(place: string): Promise<void> {
  if (!validName(path.basename(place))) throw new Error(`refusing to remove ${place}: not a skill folder`)
  const stat = await fs.lstat(place).catch(() => null)
  if (stat?.isSymbolicLink()) await fs.unlink(place)
  else if (stat) await fs.rm(place, { recursive: true })
}

/** Keep what is at `place` in `folder`, where it had the same path from `base`; returns where. */
export async function backUp(place: string, found: Found, base: string, folder: string): Promise<string> {
  const inside = path.relative(base, place)
  const isInside = !inside.startsWith('..') && !path.isAbsolute(inside)
  const to = path.join(folder, ...(isInside ? inside : place).split(/[\\/:]+/).filter(Boolean))
  // Links in a folder stay as they are; a lone one gets its whole target, or it would lead nowhere from here.
  await fs.cp(place, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: found.kind !== 'link' })
  return to
}
