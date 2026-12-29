import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import * as powershell from './powershell'
import { capture, run } from './process'
import { mapLimit, SharedCalls, sleep } from './util/async'

/**
 * Every process of this computer, read once for all who look: the resources, the ports, which agent runs in a terminal.
 * Nothing is read while nobody asks.
 */

export interface Process {
  pid: number
  ppid: number
  /** Its process group; 0 on Windows. */
  pgid: number
  /** The group in the foreground of its terminal; 0 without one and on Windows. */
  tpgid: number
  /** The program's file name. */
  name: string
  /** Unix milliseconds. */
  started: number
  /** Processor time used so far, in milliseconds. */
  cpu: number
  /** Resident memory in bytes. */
  memory: number
}

const LIMIT_MS = 8_000

export class ProcessTable {
  /** When it was read (a clock that only goes on, in milliseconds). */
  readonly at = performance.now()
  private readonly rows: ReadonlyMap<number, Process>
  private readonly under = new Map<number, number[]>()

  constructor(processes: readonly Process[]) {
    this.rows = new Map(processes.map((p) => [p.pid, p]))
    for (const { pid, ppid, started } of processes) {
      const parent = this.rows.get(ppid)
      // Windows keeps naming a parent that ended, and its id may be another program's by now, which started later.
      if (!parent || parent.started > started) continue
      const siblings = this.under.get(ppid)
      if (siblings) siblings.push(pid)
      else this.under.set(ppid, [pid])
    }
  }

  get = (pid: number): Process | null => this.rows.get(pid) ?? null
  all = (): Iterable<Process> => this.rows.values()
  children = (pid: number): readonly number[] => this.under.get(pid) ?? []

  /** `pid` and every process under it, parents first. */
  tree(pid: number): number[] {
    const found = new Set([pid])
    for (const at of found) for (const child of this.children(at)) found.add(child)
    return [...found]
  }
}

/** The last listing, done or under way, and when it began. */
let last: { began: number; table: Promise<ProcessTable> } | null = null
const calls = new SharedCalls()

/** The processes as they were at most `maxAge` milliseconds ago; with 0 the listing begins after the call. */
export function processTable(maxAge = 1_000): Promise<ProcessTable> {
  if (last && maxAge && performance.now() - last.began <= maxAge) return last.table
  return calls.run('processes', () => {
    const table = read().then((processes) => new ProcessTable(processes))
    const listing = (last = { began: performance.now(), table })
    // One that failed is no answer for later.
    table.catch(() => last === listing && (last = null))
    return table
  })
}

/** The command lines of some processes, by id; what may not be read is left out. */
export async function commandLines(pids: readonly number[]): Promise<Map<number, string>> {
  if (!pids.length) return new Map()
  if (process.platform === 'linux') return linuxCommands(pids)
  if (process.platform === 'win32') {
    const filter = pids.map((pid) => `ProcessId=${pid}`).join(' OR ')
    const script = `Get-CimInstance Win32_Process -Filter '${filter}' -Property ProcessId,CommandLine | ForEach-Object { "$($_.ProcessId) $($_.CommandLine -replace '\\s+', ' ')" }`
    return numbered(await askWindows(script).catch(() => ''))
  }
  // `ps` fails when one of them has ended, and still lists the others.
  return numbered((await capture('ps', ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')], { cwd: '/', limit: LIMIT_MS })).stdout)
}

/** Some of the variables programs were started with, by process: only `names`, whose values have no spaces. Windows does not tell. */
export async function variables(pids: readonly number[], names: readonly string[]): Promise<Map<number, Record<string, string>>> {
  if (!pids.length || process.platform === 'win32') return new Map()
  const said = process.platform === 'linux'
    ? new Map(await mapLimit(pids, 32, async (pid) => [pid, ` ${(await fsp.readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')).replaceAll('\0', ' ')}`] as const))
    : numbered((await capture('ps', ['-Eww', '-o', 'pid=,args=', '-p', pids.join(',')], { cwd: '/', limit: LIMIT_MS })).stdout)
  return new Map([...said].map(([pid, text]) => [pid, Object.fromEntries(names.flatMap((name) => {
    const value = new RegExp(`\\s${name}=(\\S+)`).exec(text)?.[1]
    return value ? [[name, value]] : []
  }))]))
}

const numbered = (text: string): Map<number, string> =>
  new Map([...text.matchAll(/^\s*(\d+) (.*)$/gm)].map(([, pid, line]) => [Number(pid), line!.trim()]))

const read = (): Promise<Process[]> => (process.platform === 'linux' ? readLinux() : process.platform === 'win32' ? readWindows() : readUnix())

async function readUnix(): Promise<Process[]> {
  const columns = 'pid=,ppid=,pgid=,tpgid=,lstart=,time=,rss=,comm='
  return parsePs(await run('ps', ['-axo', columns], { cwd: '/', env: { LC_ALL: 'C' }, limit: LIMIT_MS }))
}

const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+([\d:.]+)\s+(\d+) (.*)$/gm

export function parsePs(text: string): Process[] {
  return [...text.matchAll(PS_ROW)].map(([, pid, ppid, pgid, tpgid, started, time, kib, file]) => ({
    pid: Number(pid),
    ppid: Number(ppid),
    pgid: Number(pgid),
    tpgid: Math.max(0, Number(tpgid)),
    name: path.basename(file!.trim()),
    started: Date.parse(started!),
    // Minutes and seconds, `50:36.35`.
    cpu: Math.round(time!.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000),
    memory: Number(kib) * 1024
  }))
}

/** Programs always see 100 ticks a second. */
const TICK_MS = 10
let pageSize: Promise<number> | null = null

async function readLinux(): Promise<Process[]> {
  pageSize ??= run('getconf', ['PAGESIZE'], { cwd: '/', limit: LIMIT_MS }).then(Number, () => 4096)
  const [names, page, system] = await Promise.all([fsp.readdir('/proc'), pageSize, fsp.readFile('/proc/stat', 'utf8')])
  const boot = Number(/^btime (\d+)/m.exec(system)?.[1] ?? 0) * 1000
  // The numbered folders are processes; their threads are not listed here.
  const pids = names.filter((name) => /^\d+$/.test(name))
  // One that ends meanwhile is left out.
  const stats = await mapLimit(pids, 32, (pid) => fsp.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => ''))
  return stats.flatMap((stat) => parseStat(stat, boot, page) ?? [])
}

/** A line of `/proc/<pid>/stat`: the name stands in brackets and may hold any character. */
export function parseStat(stat: string, boot: number, page: number): Process | null {
  const [, pid, name, rest] = /^(\d+) \((.*)\) (.*)/s.exec(stat) ?? []
  if (!pid) return null
  // `f[0]` is the third field, the state.
  const f = rest!.split(' ')
  const at = (field: number): number => Number(f[field - 3])
  return {
    pid: Number(pid),
    ppid: at(4),
    pgid: at(5),
    tpgid: Math.max(0, at(8)),
    // Node names its first thread, and the system goes by that: `node-MainThread`, or `MainThread` up to Node 25.
    name: /^(?:node-)?MainThread$/.test(name!) ? 'node' : name!,
    started: boot + at(22) * TICK_MS,
    cpu: (at(14) + at(15)) * TICK_MS,
    memory: at(24) * page
  }
}

async function linuxCommands(pids: readonly number[]): Promise<Map<number, string>> {
  const lines = await mapLimit(pids, 32, (pid) => fsp.readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => ''))
  return new Map(pids.map((pid, i) => [pid, lines[i]!.replaceAll('\0', ' ').trim()] as const).filter(([, line]) => line))
}

/** On a busy computer Windows' service for this now and then answers with "a general error", and rightly a moment later. */
export async function askWindows(script: string): Promise<string> {
  for (const pause of [100, 1000]) {
    try {
      return await powershell.system.run(script, LIMIT_MS)
    } catch (e) {
      if (!(e instanceof powershell.PowerShellError) || e.kind !== 'failed') throw e
    }
    await sleep(pause)
  }
  return powershell.system.run(script, LIMIT_MS)
}

async function readWindows(): Promise<Process[]> {
  const properties = 'ProcessId,ParentProcessId,CreationDate,KernelModeTime,UserModeTime,WorkingSetSize,Name'
  const script = `Get-CimInstance Win32_Process -Property ${properties} | ForEach-Object {
    $started = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }
    "$($_.ProcessId) $($_.ParentProcessId) $started $([long](($_.KernelModeTime + $_.UserModeTime) / 10000)) $($_.WorkingSetSize) $($_.Name)"
  }`
  return parseCim(await askWindows(script))
}

export function parseCim(text: string): Process[] {
  return [...text.matchAll(/^(\d+) (\d+) (\d+) (\d+) (\d+) (.*)$/gm)].map(([, pid, ppid, started, cpu, memory, name]) => ({
    pid: Number(pid),
    ppid: Number(ppid),
    pgid: 0,
    tpgid: 0,
    name: name!.trim(),
    started: Number(started),
    cpu: Number(cpu),
    memory: Number(memory)
  }))
}

/** The computer's memory: bytes used and in all. */
export async function computerMemory(): Promise<[used: number, total: number]> {
  const total = os.totalmem()
  if (process.platform !== 'darwin') return [total - os.freemem(), total]
  // What macOS calls free leaves out the files it only keeps at hand.
  const text = await run('vm_stat', [], { cwd: '/', limit: LIMIT_MS })
  return [Math.min(usedPages(text), total), total]
}

export function usedPages(vmStat: string): number {
  const page = Number(/page size of (\d+)/.exec(vmStat)?.[1] ?? 4096)
  const pages = (name: string): number => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(vmStat)?.[1] ?? 0)
  return (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * page
}
