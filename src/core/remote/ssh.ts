import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configDir } from '../config/dir'
import { logWarn } from '../store'
import * as process_ from '../process'
import { RunError } from '../process'
import { system32 } from '../process/system32'
import { reason } from '../util/paths'
import { Machine } from './machines'
import { remoteCommand, terminalScript } from './shell'
import * as sshConfig from './ssh_config'
import type { Command } from './wsl'

export { remoteCommand, shQuote, throughLogin } from './shell'

/*
 * SSH machines are reached with the system's `ssh`. A terminal or an agent there is `ssh -t <destination> <command>` in a
 * local terminal: passphrases, host keys and codes are asked and answered in it, and Cosmo keeps none of them. What runs in
 * the background never asks anything.
 */

/** Seconds between the keepalive probes Cosmo adds, and how many may go unanswered. */
const KEEPALIVE = ['ServerAliveInterval=20', 'ServerAliveCountMax=4']
/** How long a shared connection outlives its last use (seconds). */
const LINGER_SECS = 300

/** The `ssh` program: from PATH, else Windows' own. */
export function program(): string {
  const found = process_.which('ssh')
  if (found) return found
  const own = system32('OpenSSH', 'ssh.exe')
  return process.platform === 'win32' && fs.existsSync(own) ? own : 'ssh'
}

/** How `ssh` is run. */
export interface Opts {
  /** With a terminal there. */
  tty: boolean
  /** Never ask anything. */
  batch: boolean
  compress: boolean
  /** Give up connecting after this many seconds. */
  timeout_secs: number | null
}

export const Opts = {
  default: (): Opts => ({ tty: false, batch: false, compress: false, timeout_secs: null })
}

/** The arguments before the remote command. Background runs share a connection, terminals never do. */
export function args(machine: Machine, opts: Opts): string[] {
  const shared = opts.batch ? sharedDir() : null
  // `%C` is a hash of the connection's ends.
  const share = shared ? ['ControlMaster=auto', `ControlPath=${shared}/%C`, `ControlPersist=${LINGER_SECS}`] : []
  return argsWith(machine, opts, share)
}

function argsWith({ target, port }: Machine, { tty, batch, compress, timeout_secs }: Opts, more: string[]): string[] {
  const own = sshConfig.userResolve(Machine.host(target))
  const options = [
    ...(batch ? ['BatchMode=yes'] : []),
    ...(timeout_secs === null ? [] : [`ConnectTimeout=${timeout_secs}`]),
    ...(own.keepalive ? [] : KEEPALIVE),
    ...(own.remote_command ? ['RemoteCommand=none'] : []),
    ...more
  ]
  return [
    ...(tty ? ['-t'] : []),
    ...(compress ? ['-C'] : []),
    ...options.flatMap((option) => ['-o', option]),
    ...(port === null ? [] : ['-p', String(port)]),
    // Nothing after it is read as an option.
    '--',
    target
  ]
}

/** The arguments of a port forward: a connection of its own, since `ssh` would hand the forward to a shared one and end. */
export const forwardArgs = (machine: Machine, local: number, remote: number): string[] => [
  '-N',
  '-L',
  `127.0.0.1:${local}:localhost:${remote}`,
  ...argsWith(machine, { ...Opts.default(), batch: true, timeout_secs: 15 }, ['ExitOnForwardFailure=yes', 'ControlMaster=no', 'ControlPath=none'])
]

/** The longest path of a socket (macOS; Linux has 108), and what `ssh` adds to the folder: `/`, 40 digits and, for a moment, 17 more. */
const SOCKET_PATH_MAX = 104
const SOCKET_NAME = 1 + 40 + 17

/** Whether `ssh` can keep its sockets in `dir`: short enough, and nothing in it that its options read otherwise. */
export const holdsSockets = (dir: string): boolean => Buffer.byteLength(dir) + SOCKET_NAME < SOCKET_PATH_MAX && !/[\s"'%$\\]/.test(dir)

/** The folder of the shared connections, this user's alone; null: none, and nothing is shared. Windows' `ssh` cannot share. */
function sharedDir(): string | null {
  if (process.platform === 'win32') return null
  const preferred = path.join(configDir(), 'ssh')
  try {
    if (holdsSockets(preferred)) return privateDir(preferred)
    // `/tmp` is everyone's: both folders must be the user's own.
    return privateDir(path.join(privateDir(`/tmp/cosmo-${process.geteuid!()}`), 'ssh'))
  } catch (e) {
    logWarn(`ssh connections are not shared: ${reason(e)}`)
    return null
  }
}

/** `dir`, made for this user only. Who reaches a socket in it can run commands there, so one that is a link or another user's is refused. */
export function privateDir(dir: string): string {
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  try {
    fs.mkdirSync(dir, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const stat = fs.lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== process.geteuid!()) throw new Error(`${dir} is not a private folder of this user`)
  if (stat.mode & 0o077) fs.chmodSync(dir, 0o700)
  return dir
}

const terminal = (machine: Machine, folder: string, line: string | null): Command => [
  program(),
  [...args(machine, { ...Opts.default(), tty: true, compress: true }), remoteCommand(terminalScript(folder, line))]
]

/** The user's login shell in a folder of the machine. */
export const shellArgv = (machine: Machine, folder: string): Command => terminal(machine, folder, null)

/** A shell line in a folder of the machine, in a terminal. */
export const execArgv = (machine: Machine, folder: string, line: string): Command => terminal(machine, folder, line)

/** Run a shell line on the machine without a terminal or questions; what it prints. */
export function run(machine: Machine, line: string, secs: number): Promise<string> {
  const opts = { ...Opts.default(), batch: true, timeout_secs: Math.min(secs, 30) }
  return process_.run(program(), [...args(machine, opts), remoteCommand(line)], { cwd: os.tmpdir(), limit: (secs + 5) * 1000 })
}

/** Ends the shared connection, which may still seem to stand after the network changed; the next run makes a new one. */
export async function hangUp(machine: Machine): Promise<void> {
  if (sharedDir() === null) return
  // It fails when there is none.
  await process_.capture(program(), ['-O', 'exit', ...args(machine, { ...Opts.default(), batch: true })], { cwd: os.tmpdir(), limit: 5000 }).catch(() => {})
}

/** Whether a machine can be reached; `auth`: signing in failed or needs an answer; `hostkey`: its key is unknown or has changed. */
export type Status = { state: 'online' } | { state: 'auth' | 'hostkey' | 'error'; detail: string }

/** What `ssh` says when it fails. */
const HOST_KEY = /host key verification failed|remote host identification has changed|no matching host key|host key for/i
const AUTH = /permission denied|authentication|passphrase/i

export function classify(said: string): Status {
  const detail = said.trim().split('\n').at(-1)?.trim() || 'ssh failed without saying why'
  return { state: HOST_KEY.test(said) ? 'hostkey' : AUTH.test(said) ? 'auth' : 'error', detail }
}

/** Try the machine now (15 seconds at most). */
export async function probe(machine: Machine): Promise<Status> {
  try {
    await run(machine, 'true', 10)
    return { state: 'online' }
  } catch (e) {
    if (!(e instanceof RunError) || e.kind !== 'failed') return { state: 'error', detail: e instanceof RunError && e.kind === 'timed_out' ? 'no answer in time' : reason(e) }
    return classify(e.message)
  }
}

/** A port a program there listens on. */
export interface RemotePort {
  port: number
  address: string
}

/** `ss` on Linux, else `netstat` (older Linux, macOS, BSD). */
const LISTENERS = 'ss -Hltn 2>/dev/null || netstat -an 2>/dev/null'

/** The machine's listening ports. */
export const listeners = async (machine: Machine): Promise<RemotePort[]> => parseListeners(await run(machine, LISTENERS, 15))

/** Each listening TCP port once, in order. In every format the local address is the fourth column. */
export function parseListeners(text: string): RemotePort[] {
  const found = new Map<number, string>()
  for (const line of text.split('\n')) {
    const columns = line.trim().split(/\s+/)
    if (columns.length < 5 || /^udp/i.test(columns[0]!) || !columns.some((c) => c.toUpperCase() === 'LISTEN')) continue
    // `addr:port`, `[v6]:port`, `*:port` or BSD's `addr.port`; a zone (`%lo`) is no part of the address.
    const [, address, port] = /^\[?([^\]%]*)(?:%[^\]:]*)?\]?[:.](\d+)$/.exec(columns[3]!) ?? []
    if (address !== undefined && Number(port) > 0 && !found.has(Number(port))) found.set(Number(port), address)
  }
  return [...found].map(([port, address]) => ({ port, address })).sort((a, b) => a.port - b.port)
}

/** The port here for a port of the machine: the same, or above 20000 for those only an administrator may open. */
export const localPortFor = (remote: number): number => (remote < 1024 ? 20_000 + remote : remote)
