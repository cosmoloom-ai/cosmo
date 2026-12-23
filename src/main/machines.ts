import { powerMonitor } from 'electron'
import { listeners } from '../core/ports'
import { type Machine as Saved, Machine, MachineStore, standIn } from '../core/remote'
import * as forwards from '../core/remote/forwards'
import * as ssh from '../core/remote/ssh'
import * as sshConfig from '../core/remote/ssh_config'
import { browse, tools } from '../core/remote/tools'
import * as wsl from '../core/remote/wsl'
import { mapLimit, sleep } from '../core/util/async'
import { Emitter } from '../core/util/emitter'
import type { DistroInfo, ForwardInfo, MachineInfo, MachineState, RemoteFolder, SshHost } from '../shared/machines'
import { FLOATING } from '../shared/terminals'
import type { Terminals } from './terminals'
import { text } from './text'
import type { Workspaces } from './workspaces'

/** What was found out about a machine stays true enough for this long. */
const FRESH_MS = 60_000
const AT_ONCE = 6
/** So long after the computer woke up a forward that ends was cut by its sleep: the network may take a while to be back. */
const AFTER_SLEEP_MS = 3 * 60_000
const AGAIN_MS = 5000
/** A forward answers once ssh has signed in, or says why not: ssh itself gives up after 15 seconds. */
const BINDS_WITHIN_MS = 20_000

interface Seen {
  state: MachineState
  detail: string
  has: MachineInfo['has']
  at: number
}
const UNSEEN: Seen = { state: 'unknown', detail: '', has: null, at: -Infinity }

/** The machines beside this computer: whether they can be reached, what is there, and the ports that lead to them. */
export class Machines extends Emitter<{ change: void }> {
  private readonly store = MachineStore.user()
  private readonly seen = new Map<string, Seen>()
  /** The forwards whose port here is open. */
  private readonly open = new Set<number>()
  /** The forwards at work when the computer went to sleep, by their port here. */
  private asleep: number[] = []
  private wokeAt = -Infinity

  constructor(
    private readonly workspaces: Workspaces,
    private readonly terminals: Terminals
  ) {
    super()
    forwards.on('change', ({ local }) => {
      this.open.delete(local)
      const { kind } = forwards.state(local)
      if (kind === 'running') void this.waitFor(local)
      else if (kind === 'failed' && performance.now() - this.wokeAt < AFTER_SLEEP_MS) setTimeout(() => this.again(local), AGAIN_MS)
      this.emit('change')
    })
    powerMonitor.on('suspend', () => (this.asleep = this.locals().filter((local) => forwards.state(local).kind === 'running')))
    powerMonitor.on('resume', () => {
      this.wokeAt = performance.now()
      for (const local of this.asleep.splice(0)) this.again(local)
    })
  }

  list(): MachineInfo[] {
    return this.store.list().map((machine) => {
      const { state, detail, has } = this.seen.get(machine.id) ?? UNSEEN
      return {
        id: machine.id, name: machine.label, kind: machine.kind, address: Machine.isWsl(machine) ? machine.distro : Machine.describe(machine), command: commandTo(machine),
        on: machine.enabled, state, detail, has, forwards: machine.forwards.map(({ local_port, remote_port }) => this.forwardInfo(local_port, remote_port))
      }
    })
  }

  private forwardInfo(local: number, remote: number): ForwardInfo {
    const state = forwards.state(local)
    if (state.kind === 'failed') return { local, remote, state: 'failed', detail: state.value }
    return { local, remote, state: state.kind === 'running' && !this.open.has(local) ? 'starting' : state.kind, detail: '' }
  }

  private locals = (): number[] => this.store.list().flatMap(({ forwards: all }) => all.map(({ local_port }) => local_port))

  /** How many forwards ended by themselves. */
  broken = (): number => this.locals().filter((local) => forwards.state(local).kind === 'failed').length

  /** Starts a forward that ended by itself once more; one the user stopped or removed meanwhile stays away. */
  private again(local: number): void {
    const machine = this.store.list().find(({ forwards: all }) => all.some(({ local_port }) => local_port === local))
    const saved = machine?.forwards.find(({ local_port }) => local_port === local)
    if (machine?.enabled && saved && forwards.state(local).kind === 'failed') forwards.start(machine, local, saved.remote_port)
  }

  private need(id: string): Saved {
    const machine = this.store.find(id)
    if (!machine) throw new Error(text('machines.gone'))
    return machine
  }

  private changed<T>(result: T): T {
    this.emit('change')
    return result
  }

  // ---- reaching them --------------------------------------------------------------

  /** Somebody opened the list: those in use are tried, unless they were a moment ago. Nothing is ever asked. */
  async look(): Promise<void> {
    const due = this.store.list().filter(({ id, enabled }) => enabled && performance.now() - (this.seen.get(id) ?? UNSEEN).at > FRESH_MS)
    await mapLimit(due, AT_ONCE, (machine) => this.check(machine.id))
  }

  /** Tries it now, and sees what is there. */
  async check(id: string): Promise<void> {
    const machine = this.need(id)
    const before = this.seen.get(id) ?? UNSEEN
    const mine: Seen = { state: 'checking', detail: '', has: before.has, at: performance.now() }
    this.seen.set(id, mine)
    this.emit('change')
    const status = Machine.isWsl(machine) ? await distroState(machine.distro) : await ssh.probe(machine)
    // It was tried again, or removed, meanwhile.
    if (this.seen.get(id) !== mine) return
    Object.assign(mine, { state: status.state, detail: 'detail' in status ? status.detail : '' })
    this.emit('change')
    // Looking into a distro that sleeps would wake it.
    if (status.state !== 'online') return
    mine.has = await tools(machine).catch(() => mine.has)
    if (this.seen.get(id) === mine) this.emit('change')
  }

  /** After the network changed: the old connection is let go of, and the forwards that ended with it start again. */
  async reconnect(id: string): Promise<void> {
    const machine = this.need(id)
    if (!Machine.isWsl(machine)) await ssh.hangUp(machine)
    await this.check(id)
    if (this.seen.get(id)?.state !== 'online') return
    for (const { local_port, remote_port } of machine.forwards) if (forwards.state(local_port).kind === 'failed') forwards.start(machine, local_port, remote_port)
  }

  // ---- the list -------------------------------------------------------------------

  /** The hosts of the user's SSH configuration. */
  hosts(): SshHost[] {
    const blocks = sshConfig.parseFile(sshConfig.userConfig())
    const ends = new Set(this.store.list().filter((machine) => !Machine.isWsl(machine)).map((machine) => Machine.endpoint(machine, blocks)))
    return sshConfig.hosts(blocks).map(({ alias, hostname, user, port, proxy_jump }) => ({
      alias, address: `${user ? `${user}@` : ''}${hostname}${port && port !== 22 ? `:${port}` : ''}`, via: proxy_jump, added: ends.has(Machine.endpoint({ target: alias, port: null }, blocks))
    }))
  }

  async distros(): Promise<DistroInfo[]> {
    const saved = new Set(this.store.list().filter(Machine.isWsl).map(({ distro }) => distro.toLowerCase()))
    return (await wsl.distros()).map(({ name, running }) => ({ name, running, added: saved.has(name.toLowerCase()) }))
  }

  /** Its id; it is tried at once. */
  add(typed: string, name: string): string {
    return this.added(this.store.addSsh(typed, name.trim() || null, sshConfig.parseFile(sshConfig.userConfig())))
  }

  addDistro = (distro: string): string => this.added(this.store.addWsl(distro, null))

  private added({ id }: Saved): string {
    void this.check(id)
    return id
  }

  rename = (id: string, name: string): void => void this.changed(this.store.rename(id, name))

  /** One that is off starts nothing and is not tried; its workspaces are plain folders meanwhile. */
  setOn(id: string, on: boolean): void {
    const machine = this.store.setEnabled(id, on)
    if (on) void this.check(id)
    else this.stopForwards(machine)
    this.emit('change')
  }

  /** What runs there goes on. */
  remove(id: string): void {
    this.stopForwards(this.store.remove(id))
    this.seen.delete(id)
    this.emit('change')
  }

  private stopForwards({ forwards: all }: Saved): void {
    for (const { local_port } of all) forwards.stop(local_port)
  }

  // ---- working there --------------------------------------------------------------

  async folder(id: string, path: string): Promise<RemoteFolder | null> {
    return browse(this.need(id), path)
  }

  /** Opens a folder there as a workspace; its folder here. */
  async openFolder(id: string, path: string): Promise<string> {
    const machine = this.need(id)
    if (!Machine.isWsl(machine)) return this.workspaces.open(standIn(machine, path || '~'))
    const found = await browse(machine, path)
    if (!found) throw new Error(text('machines.no_folder', { path, name: machine.label }))
    return this.workspaces.open(wsl.unc(machine.distro, found.path))
  }

  /** A shell that types the command which connects, so that whatever ssh asks is answered there; the terminal's id. */
  terminal(id: string, root: string | null): string {
    const machine = this.need(id)
    return this.terminals.quick(root ?? FLOATING, { label: machine.label, command: commandTo(machine), enter: true }, null)
  }

  // ---- ports ----------------------------------------------------------------------

  /** What listens there. */
  ports = async (id: string): Promise<number[]> => (await ssh.listeners(this.need(id))).map(({ port }) => port)

  /** Leads a port here to one there, now and whenever something starts on the machine. Without `local` a free one is taken; which. */
  async forward(id: string, remote: number, local: number | null): Promise<number> {
    const taken = new Set([...(await listeners()).map(({ port }) => port), ...this.store.list().flatMap((machine) => machine.forwards.map(({ local_port }) => local_port))])
    if (local !== null && taken.has(local)) throw new Error(text('machines.port_taken', { port: local }))
    const port = local ?? freePort(remote, taken)
    const machine = this.store.addForward(id, { remote_port: remote, local_port: port, label: null })
    forwards.start(machine, port, remote)
    this.emit('change')
    return port
  }

  startForward(id: string, local: number): void {
    const machine = this.need(id)
    const forward = machine.forwards.find(({ local_port }) => local_port === local)
    if (forward) forwards.start(machine, local, forward.remote_port)
  }

  stopForward = (local: number): void => forwards.stop(local)

  removeForward(id: string, local: number): void {
    forwards.stop(local)
    this.store.removeForward(id, local)
    this.emit('change')
  }

  private async waitFor(local: number): Promise<void> {
    const until = performance.now() + BINDS_WITHIN_MS
    for (let wait = 250; performance.now() < until; wait = Math.min(wait * 1.6, 2000)) {
      await sleep(wait)
      if (forwards.state(local).kind !== 'running' || this.open.has(local)) return
      if (!(await listeners().catch(() => [])).some(({ port }) => port === local)) continue
      this.open.add(local)
      this.emit('change')
      return
    }
  }
}

async function distroState(distro: string): Promise<{ state: MachineState }> {
  const found = (await wsl.distros()).find(({ name }) => name.toLowerCase() === distro.toLowerCase())
  return { state: !found ? 'gone' : found.running ? 'online' : 'asleep' }
}

/** Quoted, for sh and PowerShell alike, only where it has to be. */
const word = (value: string): string => (/^[\w.@:[\]%-]+$/.test(value) ? value : `'${value.replaceAll("'", '')}'`)

const commandTo = ({ kind, target, port, distro }: Saved): string => (kind === 'wsl' ? `wsl.exe -d ${word(distro)}` : `ssh ${port === null ? '' : `-p ${port} `}${word(target)}`)

/** The same port when it is free here, else the usual one for it, else the next. */
function freePort(remote: number, taken: ReadonlySet<number>): number {
  let port = ssh.localPortFor(remote)
  if (taken.has(port) && remote + 20_000 < 65_536) port = remote + 20_000
  while (taken.has(port)) port = port < 65_535 ? port + 1 : 1024
  return port
}
