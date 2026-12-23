import fs from 'node:fs'
import path from 'node:path'
import { sleepSync } from '../util/async'
import { processAlive } from '../util/process_alive'

const WAIT_MS = 3000
/** Nobody holds a lock this long: every change is a matter of milliseconds. */
const STALE_MS = 10_000
let holds = 0

/**
 * Run `fn` while no other process changes `file`. Throws when the lock cannot be had within a few seconds: nothing is
 * written without it.
 *
 * The lock is `<file>.lock`, created exclusively, holding the process id and a number of this hold. One whose process is
 * gone, or that is older than `STALE_MS` (the id may be another program's after a restart), belongs to a writer that
 * crashed and is taken over.
 */
export function withLock<T>(file: string, fn: () => T): T {
  const lock = `${file}.lock`
  const mark = `${process.pid} ${holds++}`
  take(lock, mark, file)
  try {
    return fn()
  } finally {
    // Someone who took it over as stale has a lock of their own there now.
    if (readOrNull(lock) === mark) remove(lock)
  }
}

function take(lock: string, mark: string, file: string): void {
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  for (const deadline = performance.now() + WAIT_MS; ; sleepSync(5)) {
    if (create(lock, mark)) return
    if (takeOver(lock)) continue
    if (performance.now() >= deadline) throw new Error(`could not lock ${file}`)
  }
}

function create(lock: string, mark: string): boolean {
  let fd: number
  try {
    fd = fs.openSync(lock, 'wx')
  } catch {
    return false
  }
  try {
    fs.writeSync(fd, mark)
    return true
  } catch {
    // Nobody could tell whose it is.
    remove(lock)
    return false
  } finally {
    fs.closeSync(fd)
  }
}

/** Remove the lock of a writer that is gone. False: it is held, or cannot be removed. */
function takeOver(lock: string): boolean {
  const held = readOrNull(lock)
  if (held === null) return false
  const pid = Number.parseInt(held, 10)
  const gone = pid > 0 && pid !== process.pid && !processAlive(pid)
  const stat = gone ? null : fs.statSync(lock, { throwIfNoEntry: false })
  const old = !!stat && Date.now() - stat.mtimeMs > STALE_MS
  // Only while it is still the same hold, so two takers never remove each other's.
  return (gone || old) && readOrNull(lock) === held && remove(lock)
}

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function remove(file: string): boolean {
  try {
    fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}
