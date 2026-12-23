import fs from 'node:fs'
import path from 'node:path'
import { decodeUtf8, readIfThere, replaceFile } from '../store/files'

// Careful access to settings files that belong to an agent or the user: links are followed, permissions kept, nothing is written
// over what someone else changed meanwhile, and the file as it was before Cosmo's first change stays as `<file>.cosmo-backup`.

/** Where a settings file really is: an existing file (a link's target), nothing there, or something that is no readable file. */
export type Located = { kind: 'at'; value: string } | { kind: 'absent' } | { kind: 'broken' }

export function locate(file: string): Located {
  try {
    const target = fs.realpathSync.native(file)
    return fs.statSync(target).isFile() ? { kind: 'at', value: fs.lstatSync(file).isSymbolicLink() ? target : file } : { kind: 'broken' }
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'broken' }
  }
}

/** A file's bytes and its text without a byte-order mark; null when there is no file. Throws when it is not UTF-8. */
export function readText(file: string): { raw: Buffer; text: string } | null {
  const raw = readIfThere(file)
  if (!raw) return null
  const text = decodeUtf8(raw)
  if (text === null) throw new Error(`${file} is not UTF-8 text`)
  return { raw, text: text.replace(/^\uFEFF/, '') }
}

export type JsonObject = Record<string, unknown>
export const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A JSON object file; null when there is none. Throws when it holds anything else. */
export function readObject(file: string): { raw: Buffer; object: JsonObject } | null {
  const read = readText(file)
  if (!read) return null
  const object: unknown = JSON.parse(read.text)
  if (!isObject(object)) throw new Error(`${file} is not a JSON object`)
  return { raw: read.raw, object }
}

export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

export const backupPath = (file: string): string => `${file}.cosmo-backup`

/** Keeps a copy only the user can read, unless there is one. */
function keepOriginal(file: string, bytes: Buffer): void {
  try {
    fs.writeFileSync(backupPath(file), bytes, { flag: 'wx', mode: 0o600, flush: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/**
 * Puts `bytes` at `target` in one step. With `unchangedFrom`, only while the file still holds exactly that: false when it does not.
 * A new file gets the permissions `mode`.
 */
export function swapIn(target: string, bytes: Uint8Array, unchangedFrom: Uint8Array | null, mode: number): boolean {
  const present = readIfThere(target)
  if (unchangedFrom && !present?.equals(unchangedFrom)) return false
  if (present) keepOriginal(target, present)
  return replaceFile(target, bytes, unchangedFrom, mode)
}

/** Creates a file with its folders. */
export function createFile(file: string, text: string, mode: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  swapIn(file, Buffer.from(text), null, mode)
}
