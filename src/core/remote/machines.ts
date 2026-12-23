import path from 'node:path'
import { configDir } from '../config/dir'
import { newId } from '../model'
import { readJson, updateJson } from '../store'
import { bool, fields, list, num, optNum, optStr, str } from '../util/fields'
import { FileCache } from '../util/file_cache'
import * as sshConfig from './ssh_config'

/*
 * The saved machines, in `<config>/machines.json`. Nothing secret is kept: passwords, keys and passphrases stay with OpenSSH
 * and the user's agent.
 */

export type Kind = 'ssh' | 'wsl'

/** A saved forward: a port of the machine reachable at a port here. */
export interface Forward {
  remote_port: number
  local_port: number
  label: string | null
}

export interface Machine {
  id: string
  label: string
  kind: Kind
  /** SSH: the destination without its port, an alias or `[user@]host`. */
  target: string
  port: number | null
  /** WSL: the distro. */
  distro: string
  enabled: boolean
  forwards: Forward[]
}

export const Machine = {
  isWsl: (m: Machine): boolean => m.kind === 'wsl',

  /** The host of an SSH destination. */
  host: (target: string): string => target.slice(target.lastIndexOf('@') + 1),

  describe: (m: Machine): string => (m.kind === 'wsl' ? `WSL · ${m.distro}` : m.port === null ? m.target : `${m.target}:${m.port}`),

  /** Where a destination leads once the SSH configuration is applied. Two with the same answer are one machine. */
  endpoint({ target, port }: Pick<Machine, 'target' | 'port'>, blocks: sshConfig.Block[]): string {
    const at = target.lastIndexOf('@')
    const host = sshConfig.resolve(blocks, Machine.host(target))
    const user = at < 0 ? host.user : target.slice(0, at)
    return JSON.stringify([user, host.hostname.toLowerCase(), port ?? host.port ?? 22, host.proxy_jump ?? host.proxy_command])
  }
}

/** An SSH destination as typed: an alias, `user@host`, `user@host:2222`, `ssh://user@host:2222/`, `[::1]:22`, a bare IPv6 address. */
export function parseTarget(typed: string): Pick<Machine, 'target' | 'port'> {
  const text = typed.trim()
  const rest = text.replace(/^ssh:\/\/(.*?)\/*$/i, '$1')
  const [, user, bracketed, plain, port] = /^(?:(.+)@)?(?:\[([^\]]+)\]|([^@[\]]*:[^@[\]]*:[^@[\]]*|[^@:[\]]+))(?::(.*))?$/.exec(rest) ?? []
  const host = bracketed ?? plain
  if (!host || rest.startsWith('-') || /[\s\p{Cc}]/u.test(rest)) {
    throw new Error(`"${text}" is not an SSH destination (try host, user@host, user@host:port or an alias from ~/.ssh/config)`)
  }
  if (port !== undefined && !(/^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) < 65_536)) throw new Error(`"${port}" in "${text}" is not a port`)
  return { target: user === undefined ? host : `${user}@${host}`, port: port === undefined ? null : Number(port) }
}

/**
 * The file, format 2:
 *
 *   { "version": 2, "machines": [ { "id", "name", "ssh": { "destination", "port" } or "wsl": { "distro" }, "enabled",
 *                                   "forwards": [ { "local", "remote", "note" } ] } ] }
 *
 * The earlier one is a plain list. An entry that cannot be read is kept as it is and not used; of a newer file nothing is.
 */
const FORMAT = 2

class Roster {
  machines: Machine[] = []
  private unread: unknown[] = []
  /** The file's format, when it is newer than this one. */
  newer: number | null = null

  static from(this: void, raw: unknown): Roster {
    const roster = new Roster()
    const earlier = Array.isArray(raw)
    const file = earlier ? { machines: raw } : fields(raw)
    const version = num(file.version, FORMAT)
    if (version > FORMAT) {
      roster.newer = version
      return roster
    }
    for (const entry of list(file.machines, (x) => x)) {
      try {
        roster.machines.push(earlier ? earlierMachine(entry) : machineFrom(entry))
      } catch {
        roster.unread.push(entry)
      }
    }
    return roster
  }

  toJSON(): object {
    return { version: FORMAT, machines: [...this.machines.map(entryOf), ...this.unread] }
  }
}

function machineFrom(raw: unknown): Machine {
  const o = fields(raw)
  const [ssh, wsl] = [fields(o.ssh), fields(o.wsl)]
  if ((o.ssh == null) === (o.wsl == null)) throw new Error('a machine is either an SSH host or a WSL distro')
  return {
    id: str(o.id),
    label: str(o.name),
    kind: o.wsl == null ? 'ssh' : 'wsl',
    target: o.ssh == null ? '' : str(ssh.destination),
    port: optNum(ssh.port),
    distro: o.wsl == null ? '' : str(wsl.distro),
    enabled: bool(o.enabled, true),
    forwards: list(o.forwards, (f) => {
      const { local, remote, note } = fields(f)
      return { remote_port: num(remote), local_port: num(local), label: optStr(note) }
    })
  }
}

function earlierMachine(raw: unknown): Machine {
  const o = fields(raw)
  const kind = str(o.kind, 'ssh')
  if (kind !== 'ssh' && kind !== 'wsl') throw new Error(`a machine of another kind: ${kind}`)
  return {
    id: str(o.id),
    label: str(o.label),
    kind,
    target: str(o.target, ''),
    port: optNum(o.port),
    distro: str(o.distro, ''),
    enabled: bool(o.enabled, true),
    forwards: list(o.forwards, (f) => {
      const { local_port, remote_port, label } = fields(f)
      return { remote_port: num(remote_port), local_port: num(local_port), label: optStr(label) }
    })
  }
}

/** Fields that are `undefined` are left out of the file. */
const entryOf = (m: Machine): object => ({
  id: m.id,
  name: m.label,
  ssh: m.kind === 'ssh' ? { destination: m.target, port: m.port ?? undefined } : undefined,
  wsl: m.kind === 'wsl' ? { distro: m.distro } : undefined,
  enabled: m.enabled,
  forwards: m.forwards.length > 0 ? m.forwards.map((f) => ({ local: f.local_port, remote: f.remote_port, note: f.label ?? undefined })) : undefined
})

const rosters = new FileCache((file) => readJson(file, Roster.from), new Roster())

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** The machine `key` names: its id, else its name in any case. */
const named = (machines: Machine[], key: string): Machine | null => machines.find((m) => m.id === key) ?? machines.find((m) => sameName(m.label, key)) ?? null

/** The name a new machine gets: the one asked for, else `fallback`, numbered when another machine has it. */
function freeName(machines: Machine[], asked: string | null | undefined, fallback: string): string {
  const base = asked?.trim() || fallback
  let name = base
  for (let n = 2; machines.some((m) => sameName(m.label, name)); n++) name = `${base} (${n})`
  return name
}

export class MachineStore {
  constructor(private readonly file: string) {}

  static user(): MachineStore {
    return new MachineStore(path.join(configDir(), 'machines.json'))
  }

  /** The machines this version can read. They are shared: change them with the methods here only. */
  list(): readonly Machine[] {
    return rosters.get(this.file).machines
  }

  /** By id, else by name in any case. */
  find(key: string): Machine | null {
    return named(rosters.get(this.file).machines, key)
  }

  /** Add an SSH machine; one that the user's configuration (`blocks`) leads to a saved machine is refused. */
  addSsh(typed: string, label: string | null, blocks: sshConfig.Block[]): Machine {
    const { target, port } = parseTarget(typed)
    const end = Machine.endpoint({ target, port }, blocks)
    return this.add((machines) => {
      const same = machines.find((m) => m.kind === 'ssh' && Machine.endpoint(m, blocks) === end)
      if (same) throw new Error(`${typed.trim()} reaches the same host as ${same.label}, which is already saved`)
      return { label: freeName(machines, label, Machine.host(target)), kind: 'ssh', target, port, distro: '' }
    })
  }

  addWsl(typed: string, label: string | null): Machine {
    const distro = typed.trim()
    if (!distro || /[\\/\p{Cc}]/u.test(distro)) throw new Error(`"${distro}" is not the name of a WSL distro`)
    return this.add((machines) => {
      const same = machines.find((m) => m.kind === 'wsl' && sameName(m.distro, distro))
      if (same) throw new Error(`WSL ${distro} is already saved as ${same.label}`)
      return { label: freeName(machines, label, distro), kind: 'wsl', target: '', port: null, distro }
    })
  }

  rename(key: string, name: string): Machine {
    const label = name.trim()
    if (!label) throw new Error('a machine needs a name')
    return this.change(key, (machine, machines) => {
      if (machines.some((m) => m !== machine && sameName(m.label, label))) throw new Error(`another machine is already called ${label}`)
      machine.label = label
    })
  }

  /** Use or stop using a machine; it stays saved. */
  setEnabled(key: string, on: boolean): Machine {
    return this.change(key, (machine) => (machine.enabled = on))
  }

  /** Forget a machine. What runs on it keeps running. */
  remove(key: string): Machine {
    return this.change(key, (machine, machines) => machines.splice(machines.indexOf(machine), 1))
  }

  /** Save a forward. A local port is used once across all machines. */
  addForward(key: string, forward: Forward): Machine {
    return this.change(key, (machine, machines) => {
      if (machine.kind === 'wsl') throw new Error('ports of a WSL distro already reach this computer')
      if (machines.some((m) => m.forwards.some((f) => f.local_port === forward.local_port))) throw new Error(`local port ${forward.local_port} is forwarded already`)
      machine.forwards.push(forward)
    })
  }

  removeForward(key: string, localPort: number): Machine {
    return this.change(key, (machine) => (machine.forwards = machine.forwards.filter((f) => f.local_port !== localPort)))
  }

  private add(make: (machines: Machine[]) => Omit<Machine, 'id' | 'enabled' | 'forwards'>): Machine {
    return this.edit((machines) => {
      const machine = { id: newId('m'), ...make(machines), enabled: true, forwards: [] }
      machines.push(machine)
      return machine
    })
  }

  private change(key: string, change: (machine: Machine, machines: Machine[]) => unknown): Machine {
    return this.edit((machines) => {
      const machine = named(machines, key)
      if (!machine) throw new Error(`there is no machine "${key}"`)
      change(machine, machines)
      return machine
    })
  }

  private edit(change: (machines: Machine[]) => Machine): Machine {
    return updateJson(this.file, Roster.from, (roster) => {
      if (roster.newer !== null) throw new Error(`${this.file} was written by a newer Cosmo (format ${roster.newer}); update Cosmo to change machines`)
      return change(roster.machines)
    })
  }
}
