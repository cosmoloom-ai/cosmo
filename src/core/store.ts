import fs from 'node:fs'
import path from 'node:path'
import * as home from './home'
import { now } from './model'
import { timed } from './perf'
import { decodeUtf8, readIfThere, writeAtomic } from './store/files'
import { withLock } from './store/lock'
import { logWarn } from './store/log'
import { Emitter } from './util/emitter'
import { ancestors, canonical, reason, samePath } from './util/paths'

export { hasManagedBlock, replaceFile, replaceUnchanged, upsertManagedBlock, writeAtomic } from './store/files'
export { withLock } from './store/lock'
export { logDebug, logFiles, logLevel, logPath, logWarn, type LogLevel } from './store/log'

/** Turns parsed JSON into a value (`undefined` when there is no file); throwing means the file is damaged. */
export type Reader<T> = (raw: unknown) => T

/** The `.cosmo` folder of a workspace: plain JSON and Markdown, so agents and people can read it too. */
export class Store {
  static readonly DIR = '.cosmo'
  private folder: string

  constructor(workspace: string) {
    this.folder = path.join(workspace, Store.DIR)
  }

  root(): string {
    return this.folder
  }

  path(rel: string): string {
    return path.join(this.folder, rel)
  }

  memoryDir(): string {
    return this.path('memory')
  }

  /** The user's own notes (Project › Notes); agents do not read them. */
  notesDir(): string {
    return this.path('notes')
  }

  busDir(): string {
    return this.path('bus')
  }

  runsDir(): string {
    return this.path('runs')
  }

  worktreesDir(): string {
    return this.path('worktrees')
  }

  diagramsDir(): string {
    return this.path('diagrams')
  }

  skillsDir(): string {
    return this.path('skills')
  }

  pluginsDir(): string {
    return this.path('plugins')
  }

  /** Create the folders, and a `.gitignore` for what is only of use on this computer. It names itself: opening a project changes nothing in git. */
  ensure(): void {
    for (const dir of [this.memoryDir(), this.busDir(), this.runsDir(), this.diagramsDir(), this.skillsDir(), this.pluginsDir()]) {
      try {
        fs.mkdirSync(dir, { recursive: true })
      } catch (e) {
        throw new Error(`create ${dir}: ${reason(e)}`, { cause: e })
      }
    }
    try {
      fs.writeFileSync(this.path('.gitignore'), '.gitignore\nbus/\nruns/\nworktrees/\nmissions/\ninbox.json\n*.lock\n*.tmp~\n*.corrupt-*\n', { flag: 'wx' })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }

  readJson<T>(rel: string, read: Reader<T>): T {
    return readJson(this.path(rel), read)
  }

  writeJson(rel: string, value: unknown): void {
    withLock(this.path(rel), () => writeJson(this.path(rel), value))
  }

  updateJson<T, R>(rel: string, read: Reader<T>, change: (value: T) => R): R {
    return updateJson(this.path(rel), read, change)
  }

  /** The text of a file, empty when it cannot be read. */
  readText(rel: string): string {
    try {
      return fs.readFileSync(this.path(rel), 'utf8')
    } catch {
      return ''
    }
  }

  writeText(rel: string, text: string): void {
    writeAtomic(this.path(rel), text)
  }
}

/** Parsed JSON; Maps are written as objects. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => (v instanceof Map ? Object.fromEntries(v) : v instanceof Set ? [...v] : v), 2)
}

/**
 * Read a JSON file to show it. A missing or empty one reads as `read(undefined)`. A damaged one is kept as
 * `<name>.corrupt-<time>`, logged, and reads as missing: never write that back, use `updateJson`, which refuses to.
 */
export function readJson<T>(file: string, read: Reader<T>): T {
  try {
    return tryReadJson(file, read)
  } catch (e) {
    logWarn(reason(e))
    return read(undefined)
  }
}

/** `readJson` that throws for a damaged file (after keeping it aside) and for one that cannot be read (left as it is). */
export function tryReadJson<T>(file: string, read: Reader<T>): T {
  return load(file, read).value
}

function load<T>(file: string, read: Reader<T>): { value: T; text: string | null } {
  return timed('json', file, () => {
    const bytes = readIfThere(file)
    if (!bytes) return { value: read(undefined), text: null }
    const text = decodeUtf8(bytes)
    if (text === null) throw new Error(`${file} is not UTF-8 text; kept as ${quarantine(file)}`)
    // Windows' Notepad and PowerShell put a byte-order mark before the text.
    const json = text.startsWith('\uFEFF') ? text.slice(1) : text
    if (!json.trim()) return { value: read(undefined), text }
    try {
      return { value: read(JSON.parse(json)), text }
    } catch (e) {
      throw new Error(`${file} is not valid JSON (${reason(e)}); kept as ${quarantine(file)}`, { cause: e })
    }
  })
}

/** Recovery copies kept per file. */
const RECOVERY_COPIES = 3

/** Tells of every damaged file that was kept aside: what was in it is not shown any more, and the user should know where it is. */
export const damaged = new Emitter<{ file: { file: string; kept: string } }>()

/** Move a damaged file aside. The newest copies stay; none is ever restored by itself. */
function quarantine(file: string): string {
  let time = now()
  while (fs.existsSync(`${file}.corrupt-${time}`)) time++
  const target = `${file}.corrupt-${time}`
  try {
    fs.renameSync(file, target)
  } catch {
    try {
      fs.copyFileSync(file, target)
    } catch {
      return target
    }
  }
  prune(path.dirname(file), `${path.basename(file)}.corrupt-`, RECOVERY_COPIES)
  damaged.emit('file', { file, kept: target })
  return target
}

/** The files `<prefix><number>` in `dir`, highest number first. */
function numbered(dir: string, prefix: string): { n: number; file: string }[] {
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    // No folder yet.
  }
  return names
    .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
    .map((name) => ({ n: Number(name.slice(prefix.length)), file: path.join(dir, name) }))
    .sort((a, b) => b.n - a.n)
}

function prune(dir: string, prefix: string, keep: number): void {
  for (const { file } of numbered(dir, prefix).slice(keep)) fs.rmSync(file, { force: true })
}

const SNAPSHOT_EVERY = 15 * 60
const SNAPSHOTS_KEPT = 48

/**
 * After a layout is saved: copy it to `session-snapshots/` beside it, when the newest copy is old enough (by its name, so
 * across restarts) and different. A layout lost to a bad save can then be put back by hand.
 */
export function rollingSnapshot(file: string): void {
  const dir = path.join(path.dirname(file), 'session-snapshots')
  const prefix = `${path.basename(file)}.`
  const newest = numbered(dir, prefix)[0]
  if (newest && now() - newest.n < SNAPSHOT_EVERY) return
  try {
    const present = fs.readFileSync(file)
    if (newest && fs.readFileSync(newest.file).equals(present)) return
    writeAtomic(path.join(dir, `${prefix}${now()}`), present)
    prune(dir, prefix, SNAPSHOTS_KEPT)
  } catch (e) {
    logWarn(`no snapshot of ${file}: ${reason(e)}`)
  }
}

export function writeJson(file: string, value: unknown): void {
  writeAtomic(file, toJson(value))
}

/**
 * Read, change and write a JSON file under its lock, so the app and the `cosmo` command never lose each other's changes.
 * `change` changes the value in place (`removeWhere` for lists); when it changes nothing, nothing is written. Throws, and
 * writes nothing, when the file is damaged or cannot be read, or the lock cannot be had within a few seconds.
 */
export function updateJson<T, R>(file: string, read: Reader<T>, change: (value: T) => R): R {
  return withLock(file, () => {
    const { value, text } = load(file, read)
    const before = text ?? toJson(value)
    const result = change(value)
    const next = toJson(value)
    if (next !== before) writeAtomic(file, next)
    return result
  })
}

/**
 * Write a value the caller holds whole (settings) over its file, under the lock. Nothing is written over a file that
 * cannot be read or is damaged: the caller may hold the defaults it was given instead.
 */
export function replaceJson(file: string, value: unknown): void {
  withLock(file, () => {
    const { text } = load(file, (raw) => raw)
    const next = toJson(value)
    if (next !== text) writeAtomic(file, next)
  })
}

/** Set some top-level fields of a JSON object file, leaving the others as they are on disk. */
export const setJsonFields = (file: string, values: Record<string, unknown>): void => updateJsonFields(file, () => values)

/** The same, with values that depend on what is on disk. */
export function updateJsonFields(file: string, values: (saved: Readonly<Record<string, unknown>>) => Record<string, unknown>): void {
  const object: Reader<Record<string, unknown>> = (raw) => (raw ?? {}) as Record<string, unknown>
  updateJson(file, object, (value) => {
    if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${file} is not a JSON object`)
    Object.assign(value, values(value))
  })
}

/** Append one line to a file under its lock (JSONL logs the app and the command share). */
export function appendLine(file: string, line: string): void {
  withLock(file, () => fs.appendFileSync(file, `${line.replace(/\n+$/, '')}\n`))
}

/**
 * The workspace a folder belongs to: the nearest one above (or itself) with a `.cosmo` folder, else `cwd`. Cosmo's own
 * `~/.cosmo` (worktrees) does not count, or every folder under the home would belong to a workspace there.
 */
export function findWorkspace(cwd: string): string {
  const own = [path.join(home.dir(), Store.DIR), path.join(home.real(), Store.DIR)].map(canonical)
  for (const dir of ancestors(cwd)) {
    const marker = path.join(dir, Store.DIR)
    if (path.basename(dir) === 'worktrees' || !fs.statSync(marker, { throwIfNoEntry: false })?.isDirectory()) continue
    if (!own.some((o) => samePath(canonical(marker), o))) return dir
  }
  return cwd
}
