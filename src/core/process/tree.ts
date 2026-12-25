import { spawn } from 'node:child_process'
import { logWarn } from '../store/log'
import { watchNoMore, watchOver } from './guard'

const WINDOWS = process.platform === 'win32'
const live = new Set<ProcessTree>()

/**
 * A process and everything it starts, stopped together. On Unix `pid` must lead its own process group (what `spawn` here
 * starts does, and a terminal's shell). Trees still held when Cosmo exits are killed then.
 */
export class ProcessTree {
  private readonly started = Date.now()

  private constructor(private readonly pid: number, private readonly guarded: boolean) {
    if (live.size === 0) process.on('exit', killAll)
    live.add(this)
    if (guarded) watchOver(pid)
  }

  static contain(pid: number): ProcessTree {
    return new ProcessTree(pid, false)
  }

  /** For a program that works on when nobody listens to it any more: it is stopped also when Cosmo itself is killed, or crashes. */
  static guard(pid: number): ProcessTree {
    return new ProcessTree(pid, true)
  }

  /**
   * Kill what is still running. Call it when the process itself has ended too: what it left goes then. Only the first call
   * does something, because once a group is empty its id may be given to another program.
   */
  kill(): void {
    if (!this.forget()) return
    if (WINDOWS) return killOnWindows(this.pid, this.started)
    try {
      process.kill(-this.pid, 'SIGKILL')
    } catch {
      // Nothing left of it.
    }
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

/** `taskkill` walks the tree from its root; when the root has ended, its children are found by their parent's id. */
function killOnWindows(pid: number, started: number): void {
  const orphans = `
$from = [DateTimeOffset]::FromUnixTimeMilliseconds(${started - 1000}).LocalDateTime
$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | Where-Object { $_.CreationDate -ge $from }
$ids = @(${pid})
for ($i = 0; $i -lt $ids.Count; $i++) { $ids += @($all | Where-Object { $_.ParentProcessId -eq $ids[$i] -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }) }
$ids | Select-Object -Skip 1 | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }`
  const start = (program: string, args: string[]) =>
    spawn(program, args, { windowsHide: true, stdio: 'ignore' }).on('error', (e) => logWarn(`could not stop process ${pid}: ${e.message}`))
  start('taskkill', ['/T', '/F', '/PID', String(pid)]).on('exit', (code) => {
    if (code !== 0) start('powershell', ['-NoProfile', '-NonInteractive', '-Command', orphans])
  })
}
