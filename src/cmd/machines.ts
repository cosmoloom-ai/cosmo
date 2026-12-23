import { Machine, MachineStore } from '../core/remote'
import * as ssh from '../core/remote/ssh'
import * as sshConfig from '../core/remote/ssh_config'
import * as wsl from '../core/remote/wsl'
import { Usage } from './command'
import type { Context, Words } from './context'

const store = (): MachineStore => MachineStore.user()

const json = (m: Machine): object => ({
  id: m.id,
  label: m.label,
  kind: m.kind,
  target: Machine.describe(m),
  enabled: m.enabled,
  forwards: m.forwards.map(({ remote_port, local_port }) => ({ remote_port, local_port }))
})

function find(key: string): Machine {
  const machine = store().find(key)
  if (!machine) throw new Error(`no machine "${key}"; see \`cosmo machine list\``)
  return machine
}

export function list(c: Context): void {
  const all = store().list()
  c.answer({ machines: all.map(json) }, () => {
    if (all.length === 0) c.say('No saved machines. Add one with `cosmo machine add <ssh-target>`.')
    for (const m of all) c.say(`${m.id}\t${m.label}\t${Machine.describe(m)}${m.enabled ? '' : '\t(disabled)'}`)
  })
}

export function add(c: Context, a: Words & { label: string | null; wsl: string | null }): void {
  const [target] = a.words
  if ((target === undefined) === (a.wsl === null)) throw new Usage()
  const machine = a.wsl === null ? addSsh(target!, a.label) : store().addWsl(a.wsl, a.label)
  c.answer(json(machine), () => c.say(`Saved ${machine.label} (${Machine.describe(machine)}) as ${machine.id}.`))
}

function addSsh(target: string, label: string | null): Machine {
  const config = sshConfig.userConfig()
  return store().addSsh(target, label, config === null ? [] : sshConfig.parseFile(config))
}

export function rename(c: Context, { words: [key, label] }: Words): void {
  c.say(`Renamed to ${store().rename(key!, label!).label}.`)
}

export function setEnabled(c: Context, { words: [key] }: Words, on: boolean): void {
  c.say(`${store().setEnabled(key!, on).label} ${on ? 'enabled' : 'disabled'}.`)
}

export function remove(c: Context, { words: [key] }: Words): void {
  c.say(`Removed ${store().remove(key!).label}. Its sessions on the host keep running.`)
}

/** Whether each machine can be reached, without ever asking the user anything. */
export async function status(c: Context, { words: [key] }: Words): Promise<void> {
  const wanted = key === undefined ? store().list().filter((m) => m.enabled) : [find(key)]
  const distros = wanted.some(Machine.isWsl) ? wsl.distros() : null
  const rows = await Promise.all(
    wanted.map(async (machine) => ({ machine, status: Machine.isWsl(machine) ? distroStatus(await distros!, machine) : await ssh.probe(machine) }))
  )
  c.answer({ machines: rows.map(({ machine: { id, label }, status }) => ({ id, label, status })) }, () => {
    for (const { machine, status } of rows) c.say(`${machine.label}\t${inWords(status, machine.target)}`)
  })
}

function distroStatus(distros: wsl.Distro[], { distro }: Machine): ssh.Status {
  const found = distros.find((d) => d.name.toLowerCase() === distro.toLowerCase())
  return found?.running ? { state: 'online' } : { state: 'error', detail: found ? 'stopped' : 'no such distro' }
}

function inWords(status: ssh.Status, target: string): string {
  switch (status.state) {
    case 'online':
      return 'reachable'
    case 'auth':
      return `! auth: ${status.detail} (run \`ssh ${target}\` in a terminal, or ssh-add your key)`
    case 'hostkey':
      return `! host key: ${status.detail} (verify it with \`ssh ${target}\` in a terminal)`
    case 'error':
      return `! error: ${status.detail}`
  }
}

/** The hosts of the user's `~/.ssh/config`. */
export function hosts(c: Context): void {
  const all = sshConfig.userHosts()
  c.answer(all, () => {
    for (const h of all) {
      const address = `${h.user ? `${h.user}@` : ''}${h.hostname}${h.port ? `:${h.port}` : ''}`
      c.say(`${h.alias}\t${address}${h.proxy_jump ? ` via ${h.proxy_jump}` : ''}`)
    }
  })
}

export async function distros(c: Context): Promise<void> {
  const all = await wsl.distros()
  c.answer(all, () => {
    if (all.length === 0) c.say('No WSL distros.')
    for (const d of all) c.say(`${d.name}${d.default ? ' (default)' : ''}\tWSL ${d.version}\t${d.running ? 'running' : 'stopped'}`)
  })
}

export async function ports(c: Context, { words: [key] }: Words): Promise<void> {
  const machine = find(key!)
  if (Machine.isWsl(machine)) throw new Error('WSL ports reach this computer on localhost without a forward')
  const all = await ssh.listeners(machine)
  c.answer(all, () => all.forEach((p) => c.say(`${p.port}\t${p.address}`)))
}

export function forward(c: Context, a: Words & { local: number | null }): void {
  const [key, port] = a.words
  const remote_port = portOf(port!)
  const local_port = a.local === null ? ssh.localPortFor(remote_port) : portOf(`${a.local}`)
  const { label } = store().addForward(key!, { remote_port, local_port, label: null })
  c.say(`Saved: localhost:${local_port} → ${label}:${remote_port}. It starts with the app's next terminal or agent on ${label}.`)
}

export function unforward(c: Context, { words: [key, port] }: Words): void {
  const local = portOf(port!)
  store().removeForward(key!, local)
  c.say(`Removed the forward on localhost:${local}.`)
}

function portOf(text: string): number {
  const port = Number(text)
  if (!/^\d+$/.test(text) || port < 1 || port > 65_535) throw new Usage(`not a port: ${text}`)
  return port
}
