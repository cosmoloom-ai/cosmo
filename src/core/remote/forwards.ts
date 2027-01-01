import type { ChildProcess } from 'node:child_process'
import os from 'node:os'
import * as process_ from '../process'
import { childEnded, ProcessTree } from '../process'
import { logWarn } from '../store'
import { Emitter } from '../util/emitter'
import { reason } from '../util/paths'
import type { Machine } from './machines'
import { forwardArgs, program } from './ssh'

/* The port forwards at work: one `ssh -N -L` each, ended with Cosmo. */

export type State = { kind: 'running' | 'stopped' } | { kind: 'failed'; value: string }

interface Tunnel {
  machine: string
  tree: ProcessTree | null
  running: boolean
  /** The end of what ssh said. */
  said: string
}

/** Characters of ssh's messages kept per forward. */
const SAID_MAX = 4096

const tunnels = new Map<number, Tunnel>()
const events = new Emitter<{ change: Change }>()

interface Change {
  local: number
}

/** `change`: a forward started, ended or failed. */
export const on = (name: 'change', listener: (change: Change) => void): (() => void) => events.on(name, listener)

/** Forward the port `local` here to `remote` on the machine, in place of what is forwarded there now. */
export function start(machine: Machine, local: number, remote: number): void {
  stop(local)
  const child = process_.spawn(program(), forwardArgs(machine, local, remote), { cwd: os.tmpdir(), stdio: ['ignore', 'ignore', 'pipe'] })
  const tunnel: Tunnel = { machine: machine.id, tree: child.pid === undefined ? null : ProcessTree.guard(child.pid, childEnded(child)), running: true, said: '' }
  tunnels.set(local, tunnel)
  watch(child, tunnel, local)
  events.emit('change', { local })
}

function watch(child: ChildProcess, tunnel: Tunnel, local: number): void {
  child.stderr!.setEncoding('utf8').on('data', (text: string) => (tunnel.said = (tunnel.said + text).slice(-SAID_MAX)))
  child.once('error', (e) => (tunnel.said = `ssh could not be started: ${reason(e)}`))
  child.once('exit', () => tunnel.tree?.kill())
  // After the last of what it says.
  child.once('close', () => {
    tunnel.running = false
    if (tunnels.get(local) !== tunnel) return
    logWarn(`the forward of port ${local} to ${tunnel.machine} ended: ${lastWords(tunnel) || 'ssh said nothing'}`)
    events.emit('change', { local })
  })
}

/** Empty when ssh ended without a word. */
const lastWords = ({ said }: Tunnel): string => said.trim().split('\n').at(-1)?.trim() ?? ''

export function state(local: number): State {
  const tunnel = tunnels.get(local)
  if (!tunnel) return { kind: 'stopped' }
  return tunnel.running ? { kind: 'running' } : { kind: 'failed', value: lastWords(tunnel) }
}

export function stop(local: number): void {
  const tunnel = tunnels.get(local)
  if (!tunnel) return
  tunnels.delete(local)
  tunnel.tree?.kill()
  events.emit('change', { local })
}

/** Start the machine's saved forwards that are not running: they come back with the next terminal or agent on it. */
export function ensureSaved(machine: Machine): void {
  for (const { local_port, remote_port } of machine.forwards) {
    if (state(local_port).kind !== 'running') start(machine, local_port, remote_port)
  }
}

export function stopAll(): void {
  for (const local of [...tunnels.keys()]) stop(local)
}
