import { type ChildProcess, spawn } from 'node:child_process'
import { type ProcessTable, processTable } from '../process_table'
import { logWarn } from '../store/log'
import { reason } from '../util/paths'
import { signal } from './end'
import { watchNoMore, watchOver } from './guard'
import { system32 } from './system32'

const WINDOWS = process.platform === 'win32'
const live = new Set<ProcessTree>()

/** Whether a process is known to have ended. On Windows its id may be another program's right after. */
type HasEnded = () => boolean
export const childEnded = (child: ChildProcess): HasEnded => () => child.exitCode !== null || child.signalCode !== null

/**
 * A process and everything it starts, stopped together. On Unix `pid` must lead its own process group (what `spawn` here
 * starts does, and a terminal's shell). Trees still held when Cosmo exits are killed then.
 */
export class ProcessTree {
  private readonly started = Date.now()
  private killing = Promise.resolve()

  private constructor(private readonly pid: number, private readonly hasEnded: HasEnded, private readonly guarded: boolean) {
    if (live.size === 0) process.on('exit', killAll)
    live.add(this)
    if (guarded) watchOver(pid)
  }

  static contain(pid: number, hasEnded: HasEnded): ProcessTree {
    return new ProcessTree(pid, hasEnded, false)
  }

  /** For a program that works on when nobody listens to it any more: it is stopped also when Cosmo itself is killed, or crashes. */
  static guard(pid: number, hasEnded: HasEnded): ProcessTree {
    return new ProcessTree(pid, hasEnded, true)
  }

  /**
   * Kill what is still running. Call it when the process itself has ended too: what it left goes then. Only the first call
   * does something, because once a group is empty its id may be given to another program. Resolves when all were told to go: at
   * once but on Windows, where another program does it.
   */
  kill(): Promise<void> {
    if (!this.forget()) return this.killing
    if (WINDOWS) return (this.killing = killOnWindows(this.pid, this.started, this.hasEnded()))
    try {
      process.kill(-this.pid, 'SIGKILL')
    } catch {
      // Nothing left of it.
    }
    return this.killing
  }

  /** Let it live on: Cosmo no longer kills it. */
  release(): void {
    this.forget()
  }

  private forget(): boolean {
    const held = live.delete(this)
    if (held && live.size === 0) process.off('exit', killAll)
    if (held && this.guarded) watchNoMore(this.pid)
    return held
  }
}

function killAll(): void {
  for (const tree of [...live]) tree.kill()
}

/** `taskkill` walks the tree from its root. Never of one that has ended: it would end whoever has the id now. */
async function killOnWindows(pid: number, started: number, hasEnded: boolean): Promise<void> {
  if (!hasEnded && (await taskkill(pid)) === 0) return
  try {
    for (const one of leftBy(pid, started, await processTable(0))) signal(one, 'SIGKILL')
  } catch (e) {
    logWarn(`what process ${pid} left was not looked for: ${reason(e)}`)
  }
}

const taskkill = (pid: number): Promise<number | null> => new Promise((resolve) => {
  const child = spawn(system32('taskkill.exe'), ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' })
  child.on('error', (e) => {
    logWarn(`could not stop process ${pid}: ${e.message}`)
    resolve(null)
  })
  child.on('exit', resolve)
})

/** What a program that ended left running: Windows goes on naming it as the parent. Others had its id before (`started`), or have it now. */
export function leftBy(pid: number, started: number, table: ProcessTable): number[] {
  const now = table.get(pid)
  const until = now && now.started > started ? now.started : Infinity
  const orphans = [...table.all()].filter((one) => one.ppid === pid && one.started >= started - 1000 && one.started < until)
  return orphans.flatMap((orphan) => table.tree(orphan.pid))
}
