import fsp from 'node:fs/promises'
import { commandLines, processTable, type ProcessTable } from './process_table'
import { capture, run } from './process'
import { mapLimit, SharedCalls } from './util/async'
import { canonical, comparable, reason } from './util/paths'

/**
 * The ports the programs of a workspace listen on: every listening TCP socket of this computer with its process, matched to
 * the folder the process runs in or, when that says nothing, one its command line names.
 */

export interface Listener {
  port: number
  /** The address it is bound to (`0.0.0.0`, `127.0.0.1`, `::`…). */
  address: string
  /** null: another user's, which the system does not tell. */
  pid: number | null
  process: string
  command: string
  cwd: string | null
}

export interface WorkspacePort extends Listener {
  /** The folder it belongs to: the workspace or one of its worktrees. */
  owner: string
  matched: 'cwd' | 'command' | 'started'
}

/** A listening socket as the system lists it. */
type Socket = Pick<Listener, 'port' | 'address' | 'pid'>

const LIMIT_MS = 8_000
const shared = new SharedCalls()

/** Every listening TCP port of this computer. Callers at the same moment share one look. */
export const listeners = (): Promise<Listener[]> => shared.run('listeners', scan)

async function scan(): Promise<Listener[]> {
  const sockets = onePerProcess(await listSockets())
  const pids = [...new Set(sockets.flatMap(({ pid }) => pid ?? []))]
  const [table, commands, folders] = await Promise.all([processTable(), commandLines(pids), workingFolders(pids)])
  return sockets.map((socket) => {
    const pid = socket.pid ?? -1
    return { ...socket, process: table.get(pid)?.name ?? '', command: commands.get(pid) ?? '', cwd: folders.get(pid) ?? null }
  })
}

/** A server on "localhost" listens on IPv4 and IPv6: one row for each process and port, the IPv4 one. */
export function onePerProcess(sockets: readonly Socket[]): Socket[] {
  const six = (s: Socket): number => Number(s.address.includes(':'))
  const kept = new Map<string, Socket>()
  for (const s of [...sockets].sort((a, b) => a.port - b.port || six(a) - six(b))) {
    const key = `${s.pid} ${s.port}`
    if (!kept.has(key)) kept.set(key, s)
  }
  return [...kept.values()]
}

const listSockets = (): Promise<Socket[]> => (process.platform === 'linux' ? linuxSockets() : process.platform === 'win32' ? windowsSockets() : unixSockets())

const windowsSockets = async (): Promise<Socket[]> => parseNetstat(await run('netstat', ['-ano'], { cwd: '.', limit: LIMIT_MS }))

/** The rows of `netstat -ano` whose other end is open to anyone: the word for "listening" is in the user's language. */
export function parseNetstat(text: string): Socket[] {
  return [...text.matchAll(/^\s*TCP\s+(\S+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S.*?(\d+)\s*$/gim)].flatMap(([, local, pid]) => {
    const at = splitAddress(local!)
    return at ? { ...at, pid: Number(pid) } : []
  })
}

const unixSockets = async (): Promise<Socket[]> => parseLsof(await lsof(['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'])).flatMap(({ pid, name }) => {
  const at = splitAddress(name)
  return at ? { ...at, pid } : []
})

/** `lsof` fails when it found nothing, or not all it was asked for. */
const lsof = async (args: string[]): Promise<string> =>
  (await capture(process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof', args, { cwd: '/', limit: LIMIT_MS })).stdout

/** The output of `lsof -Fpn`: a line `p<pid>`, then a line `n<name>` for each of its files. */
export function parseLsof(text: string): { pid: number; name: string }[] {
  let pid = 0
  const found: { pid: number; name: string }[] = []
  for (const line of text.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1))
    else if (line[0] === 'n') found.push({ pid, name: line.slice(1) })
  }
  return found
}

/** `[::]:3000`, `0.0.0.0:80`, `*:5173`. */
function splitAddress(text: string): Pick<Listener, 'address' | 'port'> | null {
  const [, host, port] = /^\[?(.*?)\]?:(\d+)$/.exec(text) ?? []
  return port ? { address: host!, port: Number(port) } : null
}

async function linuxSockets(): Promise<Socket[]> {
  const tables = await Promise.all(['tcp', 'tcp6'].map((name) => fsp.readFile(`/proc/net/${name}`, 'utf8').catch(() => '')))
  const sockets = tables.flatMap(parseProcNet)
  const holders = await socketHolders(new Set(sockets.map((s) => s.inode)))
  // Read after them: it has to know every one.
  const table = [...holders.values()].some((pids) => pids.length > 1) ? await processTable(0) : null
  return sockets.map(({ address, port, inode }) => {
    const pids = holders.get(inode) ?? []
    return { address, port, pid: table ? opener(pids, table) : pids[0] ?? null }
  })
}

/** Of the programs that hold one socket the one that opened it: what it starts may get the socket from it without using it. */
export function opener(holders: readonly number[], table: ProcessTable): number | null {
  const started = new Set(holders.flatMap((pid) => table.tree(pid).slice(1)))
  return holders.filter((pid) => !started.has(pid)).sort((a, b) => a - b)[0] ?? null
}

/** The listening rows (state `0A`) of `/proc/net/tcp` or `tcp6`, with their socket's number. */
export function parseProcNet(text: string): { address: string; port: number; inode: string }[] {
  return text.split('\n').slice(1).flatMap((line) => {
    const f = line.trim().split(/\s+/)
    const [host, port] = (f[1] ?? '').split(':')
    return f[3] === '0A' && port && f[9] ? { address: hexAddress(host!), port: parseInt(port, 16), inode: f[9] } : []
  })
}

/** An address as `/proc` has it: words of four bytes, each with its last byte first. */
function hexAddress(hex: string): string {
  const bytes = Buffer.from(hex, 'hex').swap32()
  if (bytes.length === 4) return bytes.join('.')
  const groups = Array.from({ length: 8 }, (_, i) => bytes.readUInt16BE(i * 2).toString(16))
  // The URL parser writes IPv6 the short, usual way.
  return new URL(`http://[${groups.join(':')}]`).hostname.slice(1, -1)
}

/** Which processes have each of these sockets open. */
async function socketHolders(wanted: ReadonlySet<string>): Promise<Map<string, number[]>> {
  const holders = new Map<string, number[]>()
  if (!wanted.size) return holders
  const pids = (await fsp.readdir('/proc')).filter((name) => /^\d+$/.test(name))
  await mapLimit(pids, 16, async (pid) => {
    // Another user's process does not show its files.
    const files = await fsp.readdir(`/proc/${pid}/fd`).catch(() => [])
    for (const file of files) {
      const target = await fsp.readlink(`/proc/${pid}/fd/${file}`).catch(() => '')
      const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1]
      if (inode && wanted.has(inode)) holders.set(inode, [...(holders.get(inode) ?? []), Number(pid)])
    }
  })
  return holders
}

/** The folders processes run in. Windows does not tell. */
async function workingFolders(pids: readonly number[]): Promise<Map<number, string>> {
  if (!pids.length || process.platform === 'win32') return new Map()
  if (process.platform === 'linux') {
    const folders = await mapLimit(pids, 16, (pid) => fsp.readlink(`/proc/${pid}/cwd`).catch(() => ''))
    return new Map(pids.map((pid, i) => [pid, folders[i]!] as const).filter(([, folder]) => folder))
  }
  return new Map(parseLsof(await lsof(['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn'])).map(({ pid, name }) => [pid, name]))
}

/**
 * The listeners that belong to `folders`: by where they run, else by what their command names, else by the folder they were started in
 * as far as `started` knows it (by process); the deepest folder wins.
 */
export function attribute(list: readonly Listener[], folders: readonly string[], started: ReadonlyMap<number, string> = new Map()): WorkspacePort[] {
  // The system tells real paths; a command may also name the folder as the user spells it.
  const keyed = folders
    .map((folder) => ({ folder, real: comparable(canonical(folder)), spelled: comparable(folder) }))
    .filter(({ real }) => real)
    .sort((a, b) => b.real.length - a.real.length)
  const holding = (folder: string | null | undefined): (typeof keyed)[number] | undefined => {
    const at = folder && comparable(folder)
    return at ? keyed.find(({ real }) => at === real || at.startsWith(`${real}/`)) : undefined
  }
  return list.flatMap((l): WorkspacePort[] => {
    const byCwd = holding(l.cwd)
    if (byCwd) return [{ ...l, owner: byCwd.folder, matched: 'cwd' }]
    const command = process.platform === 'win32' ? l.command.replaceAll('\\', '/').toLowerCase() : l.command
    const named = keyed.find(({ real, spelled }) => namesFolder(command, spelled) || namesFolder(command, real))
    if (named) return [{ ...l, owner: named.folder, matched: 'command' }]
    const from = l.pid !== null && started.get(l.pid)
    const place = from ? holding(canonical(from)) : undefined
    return place ? [{ ...l, owner: place.folder, matched: 'started' }] : []
  })
}

/**
 * Whether a command line names `folder` or something in it, as a whole path: `/work/app` is in `node /work/app/x.js`, not in
 * `node /work/app-old/x.js` or `/home/me/work/app`. So Stop never reaches another project's server.
 */
export function namesFolder(command: string, folder: string): boolean {
  if (!folder) return false
  for (let at = command.indexOf(folder); at >= 0; at = command.indexOf(folder, at + 1)) {
    const before = command.slice(0, at)
    const after = command.slice(at + folder.length)
    if (!/[\p{L}\p{N}._-]$/u.test(before) && /^($|[\s/"',;:])/.test(after)) return true
  }
  return false
}

/** Stop the process that listens on a port, with what it started. `force`: it was asked before and is still there. */
export async function stop(pid: number, force = false): Promise<void> {
  const refuse = (): never => {
    throw new Error(`not stopping process ${pid}`)
  }
  // 0 to 4 are the system's own; and a signal to 0 or below goes to whole groups.
  if (!Number.isInteger(pid) || pid <= 4) return refuse()
  const tree = (await processTable(0)).tree(pid)
  if (tree.includes(process.pid)) return refuse()
  if (process.platform === 'win32') {
    await run('taskkill', ['/PID', String(pid), '/T', '/F'], { cwd: '.', limit: LIMIT_MS })
    return
  }
  const signal = force ? 'SIGKILL' : 'SIGTERM'
  // The parent first: one that sees its worker end may start another.
  try {
    process.kill(pid, signal)
  } catch (e) {
    throw new Error(reason(e))
  }
  for (const child of tree.slice(1)) {
    try {
      process.kill(child, signal)
    } catch {
      // Ended with its parent.
    }
  }
}
