import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { startedBy } from '../pid'
import { logWarn, writeAtomic } from '../store'
import { sleep } from '../util/async'
import { reason, samePath } from '../util/paths'

/** Another Cosmo has the workspace open. */
export class WorkspaceInUse extends Error {
  readonly kind = 'in_use'

  constructor(
    readonly root: string,
    /** Its process; 0 when that cannot be told. */
    readonly pid: number
  ) {
    super(pid ? `${root} is open in another Cosmo (process ${pid})` : `${root} is open in another Cosmo`)
    this.name = 'WorkspaceInUse'
  }
}

/** The lock file, held: how to let it go. */
type Hold = () => void

interface Shared {
  users: number
  hold: Promise<Hold>
}

/** What this process holds, so a workspace opened again shares its lock. */
const held = new Map<string, Shared>()
let holds = 0

/**
 * `.cosmo/app.lock`, held while this app has the workspace open: one app at a time drains its outbox and resumes its
 * sessions. What counts is the system's lock on the open file: it goes with the process however that ends, so a file left
 * by a crash keeps no workspace shut. The file names the holder's process, for the message.
 */
export class WorkspaceLock {
  private released = false

  private constructor(
    private readonly file: string,
    private readonly shared: Shared
  ) {}

  static async acquire(file: string): Promise<WorkspaceLock> {
    let shared = held.get(file)
    if (!shared) held.set(file, (shared = { users: 0, hold: take(file) }))
    shared.users++
    try {
      await shared.hold
    } catch (e) {
      if (held.get(file) === shared) held.delete(file)
      throw e
    }
    return new WorkspaceLock(file, shared)
  }

  /** The last one to let go of a workspace frees it. */
  release(): void {
    if (this.released) return
    this.released = true
    if (--this.shared.users > 0) return
    held.delete(this.file)
    void this.shared.hold.then((letGo) => letGo())
  }
}

const TRIES = 10

async function take(file: string): Promise<Hold> {
  // A lock just let go can stay for a moment, in a process that is being started: a few tries.
  for (let tries = 0; ; tries++) {
    const fd = await openLocked(file)
    if (fd === 'unknown') return takeByPid(file)
    if (fd === 'unwritable') return () => {}
    if (fd !== 'held') return hold(fd)
    if (tries === TRIES) throw new WorkspaceInUse(rootOf(file), await holder(file))
    await sleep(20)
  }
}

const rootOf = (file: string): string => path.dirname(path.dirname(file))
const line = (): string => `${process.pid} ${holds++}\n`

function hold(fd: number): Hold {
  fs.ftruncateSync(fd)
  fs.writeSync(fd, line(), 0)
  return () => {
    // Emptied and left there: another process may have it open and be about to lock it.
    fs.ftruncateSync(fd)
    fs.closeSync(fd)
  }
}

/** Darwin's `O_EXLOCK`, and libuv's on Windows, where no one else can open the file then: Node has no names for them. */
const LOCKING: Partial<Record<NodeJS.Platform, number>> = { darwin: 0x20 | fs.constants.O_NONBLOCK, win32: 0x1000_0000 }

/** The file open and locked; `held` by another process; `unknown`: no such locks here; `unwritable`: nothing to lock. */
async function openLocked(file: string): Promise<number | 'held' | 'unknown' | 'unwritable'> {
  const flags = fs.constants.O_RDWR | fs.constants.O_CREAT
  const locking = LOCKING[process.platform]
  try {
    const fd = fs.openSync(file, flags | (locking ?? 0))
    if (locking !== undefined) return fd
    const answer = await flock(fd)
    if (answer !== 'locked') fs.closeSync(fd)
    return answer === 'locked' ? fd : answer
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EBUSY') return 'held'
    if (code === 'ENOTSUP' || code === 'EOPNOTSUPP' || code === 'ENOLCK') return 'unknown'
    // A folder that cannot be written opens without a lock.
    logWarn(`could not lock ${file}: ${reason(e)}`)
    return 'unwritable'
  }
}

/** Linux: the `flock` command locks the open file it is given; the lock then stays with ours. */
function flock(fd: number): Promise<'locked' | 'held' | 'unknown'> {
  return new Promise((done) => {
    const child = spawn('flock', ['--nonblock', '--exclusive', '--conflict-exit-code', '75', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] })
    child.on('error', () => done('unknown'))
    child.on('exit', (code) => done(code === 0 ? 'locked' : code === 75 ? 'held' : 'unknown'))
  })
}

/** Where files cannot be locked (some network folders), the process the file names decides, while it runs. */
async function takeByPid(file: string): Promise<Hold> {
  const pid = writer(file)
  const written = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs
  if (pid && pid !== process.pid && written !== undefined && (await startedBy(pid, written / 1000))) throw new WorkspaceInUse(rootOf(file), pid)
  const text = line()
  writeAtomic(file, text)
  return () => {
    if (readText(file) === text) fs.rmSync(file, { force: true })
  }
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const writer = (file: string): number => Number.parseInt(readText(file), 10) || 0

/** Who holds the lock: it writes its id right after taking it. On Windows nobody can read that, but the app tells what it has open. */
async function holder(file: string): Promise<number> {
  for (let tries = 0; tries < TRIES && process.platform !== 'win32'; tries++) {
    const pid = writer(file)
    if (pid) return pid
    await sleep(50)
  }
  const { instances } = await import('../control')
  return (await instances()).find((app) => app.workspaces.some((root) => samePath(root, rootOf(file))))?.pid ?? 0
}
