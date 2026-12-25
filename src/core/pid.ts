import fsp from 'node:fs/promises'
import { system } from './powershell'
import { run } from './process'
import { processAlive } from './util/process_alive'

export { processAlive }

/** When process `pid` started (seconds since 1970); null when the system does not say. */
export async function processStarted(pid: number): Promise<number | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null
  // Of itself a program knows it. Asking Windows would hold up the start of the app.
  if (pid === process.pid) return toSeconds(Date.now() / 1000 - process.uptime())
  try {
    if (process.platform === 'linux') return await startedOnLinux(pid)
    if (process.platform === 'win32') {
      const script = `[DateTimeOffset]::new((Get-Process -Id ${pid}).StartTime).ToUnixTimeSeconds()`
      return toSeconds(Number(await system.run(script, 10_000)))
    }
    const text = await run('ps', ['-o', 'lstart=', '-p', String(pid)], { cwd: '/', env: { LC_ALL: 'C' }, limit: 5000 })
    return toSeconds(Date.parse(text.trim()) / 1000)
  } catch {
    return null
  }
}

/** Field 22 of `/proc/<pid>/stat` counts clock ticks (always 100 a second for programs) since the system started. */
async function startedOnLinux(pid: number): Promise<number | null> {
  const [stat, system] = await Promise.all([fsp.readFile(`/proc/${pid}/stat`, 'utf8'), fsp.readFile('/proc/stat', 'utf8')])
  const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
  const boot = Number(/^btime (\d+)/m.exec(system)?.[1])
  return toSeconds(boot + ticks / 100)
}

const toSeconds = (n: number): number | null => (Number.isFinite(n) && n > 0 ? Math.floor(n) : null)

/**
 * Is `pid` running, and the process that was already running at `at` (when it wrote something)? One that started later is
 * another program that got the same id. When the start time is unknown, running is enough.
 */
export async function startedBy(pid: number, at: number): Promise<boolean> {
  if (!processAlive(pid)) return false
  const started = await processStarted(pid)
  // Whole seconds, and clocks round: a little slack.
  return started === null || started <= at + 2
}
