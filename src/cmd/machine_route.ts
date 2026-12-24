import { Machine, MachineStore } from '../core/remote'
import * as ssh from '../core/remote/ssh'
import { capture } from '../core/process'
import { become } from './child'
import { Usage } from './command'
import { type Io, processIo } from './context'
import { Exit } from './exit'

/** Whoever is no terminal gives up on an answer after a minute. */
const TOOL_MS = 55_000

/** Runs `cosmo --machine <key> <command…>` on that machine, with the `cosmo` installed there: in this terminal, or for whoever reads `io`. */
export async function route(io: Io, own: string[], rest: string[]): Promise<void> {
  const { machine, command } = routed([...own, ...rest], MachineStore.user())
  if (io === processIo) {
    const { program, args } = remoteCommand(machine, command, !!process.stdin.isTTY && !!process.stdout.isTTY)
    return become(program, args)
  }
  const { program, args } = remoteCommand(machine, command, false)
  const { code, stdout, stderr } = await capture(program, args, { cwd: process.cwd(), limit: TOOL_MS, signal: io.gone })
  io.out(stdout)
  if (code !== 0) throw new Exit(code ?? 1, stderr.trim())
}

/** The machine a command line names, and the command without it. */
export function routed(argv: string[], store: MachineStore): { machine: Machine; command: string[] } {
  const at = argv.findIndex((arg) => arg === '--machine' || arg.startsWith('--machine='))
  const inline = argv[at]!.startsWith('--machine=')
  const key = inline ? argv[at]!.slice('--machine='.length) : argv[at + 1]
  const command = argv.toSpliced(at, inline ? 1 : 2)
  if (!key || command.length === 0) throw new Usage('usage: cosmo --machine <id|label> <command…>')
  const machine = store.find(key)
  if (!machine) throw new Error(`no machine "${key}"; see \`cosmo machine list\``)
  if (!machine.enabled) throw new Error(`${machine.label} is disabled; \`cosmo machine enable ${machine.label}\``)
  return { machine, command }
}

/** What runs `cosmo <command>` there: the login shell finds `cosmo` on its PATH, whatever shell that is. */
export function remoteCommand(machine: Machine, command: string[], tty: boolean): { program: string; args: string[] } {
  const line = ['cosmo', ...command.map(ssh.shQuote)].join(' ')
  if (Machine.isWsl(machine)) return { program: 'wsl.exe', args: ['-d', machine.distro, '--exec', '/bin/sh', '-c', ssh.throughLogin('"$0"'), line] }
  const script = ssh.remoteCommand(ssh.throughLogin(ssh.shQuote(line)))
  return { program: ssh.program(), args: [...ssh.args(machine, { ...ssh.Opts.default(), tty }), script] }
}
