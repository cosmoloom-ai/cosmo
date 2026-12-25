import fs from 'node:fs'
import path from 'node:path'
import { sleepSync } from '../util/async'
import { reason } from '../util/paths'

const MAC = process.platform === 'darwin'
const { O_WRONLY, O_CREAT, O_TRUNC, O_SYNC } = fs.constants
let writes = 0

/** Write a file through a temporary one beside it, so readers never see half of it. Its permissions stay. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  swap(file, toBuffer(data), null)
}

/** `replaceFile` for a file the caller read as `before`: false, and nothing written, when it holds something else now. */
export function replaceUnchanged(file: string, data: string | Uint8Array, before: string | Uint8Array): boolean {
  return replaceFile(file, data, before)
}

/**
 * Write a file of the user's so that a crash or a full disk leaves the old one whole, keeping what makes it theirs: a
 * link stays a link (its target is written), the permissions stay, and a file with other hard links is written in place.
 * With `before`, nothing is written (false) when the file no longer holds exactly that. `newMode` are the permissions of a
 * file that is not there yet.
 */
export function replaceFile(file: string, data: string | Uint8Array, before: string | Uint8Array | null = null, newMode: number | null = null): boolean {
  let target = file
  try {
    target = fs.realpathSync.native(file)
  } catch {
    // Not there yet.
  }
  const expected = before === null ? null : toBuffer(before)
  const stat = fs.statSync(target, { throwIfNoEntry: false })
  if (stat && stat.nlink > 1) {
    if (expected && !holds(target, expected)) return false
    writeSynced(target, target, O_WRONLY, toBuffer(data), null)
    return true
  }
  return swap(target, toBuffer(data), expected, newMode)
}

function modeOf(file: string): number | null {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  return stat ? stat.mode & 0o7777 : null
}

const toBuffer = (data: string | Uint8Array): Buffer => (typeof data === 'string' ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength))

function swap(file: string, data: Buffer, before: Buffer | null, newMode: number | null = null): boolean {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}-${writes++}.tmp~`)
  try {
    writeSynced(temp, file, O_WRONLY | O_CREAT | O_TRUNC, data, modeOf(file) ?? newMode)
    if (before && !holds(file, before)) {
      fs.rmSync(temp, { force: true })
      return false
    }
    rename(temp, file)
  } catch (e) {
    fs.rmSync(temp, { force: true })
    throw e
  }
  syncFolder(dir)
  return true
}

/**
 * Write and flush, so that after a power loss the file is the old one or the new one, never an empty one. On macOS Node's
 * `fsync` also waits for the drive's own cache (milliseconds on every save); opening with O_SYNC is the plain flush.
 * `wanted` is the file it is for: an error names that one.
 */
function writeSynced(file: string, wanted: string, flags: number, data: Buffer, mode: number | null): void {
  try {
    const fd = fs.openSync(file, MAC ? flags | O_SYNC : flags, mode ?? 0o666)
    try {
      for (let at = 0; at < data.length; ) at += fs.writeSync(fd, data, at)
      // Windows does not empty a file as it opens it for this.
      if (!(flags & O_TRUNC)) fs.ftruncateSync(fd, data.length)
      if (mode !== null) fs.fchmodSync(fd, mode)
      if (!MAC) fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch (e) {
    throw new Error(`could not write ${named(wanted)}: ${reason(e)}`, { cause: e })
  }
}

/** A file with its folder: enough to know it, short enough to leave room for the reason. */
const named = (file: string): string => path.join(path.basename(path.dirname(file)), path.basename(file))

/** Windows refuses to replace a file another program has open for a moment (antivirus, a reader): try a few times. */
function rename(from: string, to: string): void {
  for (let tries = 0; ; tries++) {
    try {
      return fs.renameSync(from, to)
    } catch (e) {
      if (process.platform !== 'win32' || tries >= 20) throw new Error(`could not write ${named(to)}: ${reason(e)}`, { cause: e })
      sleepSync(10)
    }
  }
}

/** The rename itself is in the folder. Only Linux needs the flush, and some file systems refuse it. */
function syncFolder(dir: string): void {
  if (process.platform !== 'linux') return
  try {
    const fd = fs.openSync(dir, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    // Best effort.
  }
}

function holds(file: string, data: Buffer): boolean {
  try {
    return fs.readFileSync(file).equals(data)
  } catch {
    return false
  }
}

const BEGIN = '<!-- cosmo:begin -->'
const END = '<!-- cosmo:end -->'

/**
 * Put `body` between Cosmo's markers in a text file of the user's (`CLAUDE.md`, `AGENTS.md`), leaving everything else as it
 * is, line endings, link and permissions too. Not written when it is already there; a file that is not UTF-8 text is an
 * error, never replaced. When it changes meanwhile, the block goes once more into what it holds then.
 */
export function upsertManagedBlock(file: string, body: string): void {
  const target = locate(file)
  for (let tries = 0; tries < 2; tries++) {
    const raw = readIfThere(target)
    if (!raw) return writeAtomic(target, withManagedBlock('', body))
    const text = decodeUtf8(raw)
    if (text === null) throw new Error(`${target} is not UTF-8 text`)
    const next = withManagedBlock(text, body)
    if (next === text || replaceFile(target, next, raw)) return
  }
  throw new Error(`${file} kept changing while Cosmo wrote to it`)
}

/** Whether `upsertManagedBlock` put a block into this file before, and it is still there. */
export const hasManagedBlock = (file: string): boolean => readIfThere(file)?.includes(BEGIN) ?? false

/** Where a file of the user's really is: a link's target, or the path itself when nothing is there. */
function locate(file: string): string {
  let target = file
  try {
    target = fs.realpathSync.native(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return file
    throw new Error(`${file} is not a file Cosmo can write to`, { cause: e })
  }
  if (!fs.statSync(target).isFile()) throw new Error(`${file} is not a file Cosmo can write to`)
  return target
}

/** The bytes of a file; null when there is none. */
export function readIfThere(file: string): Buffer | null {
  try {
    return fs.readFileSync(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`could not read ${file}: ${reason(e)}`, { cause: e })
  }
}

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** The text of UTF-8 bytes (a byte-order mark stays); null when they are something else. */
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return strict.decode(bytes)
  } catch {
    return null
  }
}

function withManagedBlock(existing: string, body: string): string {
  const nl = existing.includes('\r\n') ? '\r\n' : '\n'
  const block = [BEGIN, ...body.trim().split(/\r?\n/), END].join(nl)
  const from = existing.indexOf(BEGIN)
  const to = existing.indexOf(END, Math.max(from, 0))
  if (from >= 0 && to > from) return existing.slice(0, from) + block + existing.slice(to + END.length)
  if (!existing.trim()) return block + nl
  return existing.trimEnd() + nl + nl + block + nl
}
