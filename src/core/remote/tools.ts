import os from 'node:os'
import * as process_ from '../process'
import { AgentKind } from '../providers'
import { Machine } from './machines'
import { remoteCommand, shPath, shQuote, throughLogin } from './shell'
import * as ssh from './ssh'
import * as wsl from './wsl'

/* What there is on a machine: the programs a workspace there needs, and its folders. Nothing of this ever asks the user anything. */

/** What Cosmo's own lines start with: a login shell may greet before them. */
const MARK = 'cosmo:'
const LIMIT_SECS = 20
/** Folders listed of one that holds more. */
const FOLDERS_MAX = 1000

/** Runs a script of `/bin/sh` there; what it prints. */
const run = (machine: Machine, script: string): Promise<string> => {
  if (!Machine.isWsl(machine)) return ssh.run(machine, script, LIMIT_SECS)
  const [program, args] = wsl.execArgv(machine.distro, '~', remoteCommand(script))
  return process_.run(program, args, { cwd: os.tmpdir(), limit: LIMIT_SECS * 1000 })
}

export interface Tools {
  /** `2.43.0`; null: there is no git. */
  git: string | null
  /** The agents that can be started there. */
  agents: AgentKind[]
}

/** The names as the user's login shell finds them, which is how agents are started there. */
export async function tools(machine: Machine): Promise<Tools> {
  const kinds = AgentKind.all().map((kind) => [kind, AgentKind.spec(kind).command] as const).filter(([, command]) => command)
  const commands = [...new Set(kinds.map(([, command]) => command))]
  const look = `echo "${MARK}git $(git --version 2>/dev/null)"; for p in ${commands.map(shQuote).join(' ')}; do command -v "$p" >/dev/null 2>&1 && echo "${MARK}has $p"; done; true`
  // A WSL command goes through the login shell already.
  const said = await run(machine, Machine.isWsl(machine) ? look : throughLogin(shQuote(remoteCommand(look))))
  const has = new Set(marked(said, 'has'))
  // Two kinds can share a program: it is one agent there, called as the first.
  const first = kinds.filter(([, command], i) => kinds.findIndex(([, other]) => other === command) === i)
  return { git: /\d+(?:\.\d+)+/.exec(marked(said, 'git')[0] ?? '')?.[0] ?? null, agents: first.filter(([, command]) => has.has(command)).map(([kind]) => kind) }
}

export interface Folder {
  /** Its whole path. */
  path: string
  /** A repository. */
  git: boolean
  folders: { name: string; git: boolean }[]
}

/** What is in a folder of the machine; null: there is no such folder. */
export async function browse(machine: Machine, folder: string): Promise<Folder | null> {
  const said = await run(machine, `cd ${shPath(folder.trim() || '~')} 2>/dev/null || exit 0; echo "${MARK}at $PWD"; ls -1ApL 2>/dev/null | sed -n 's|^\\(.*\\)/$|${MARK}in \\1|p' | head -n ${FOLDERS_MAX}; ls -1d .git */.git 2>/dev/null | sed 's|^|${MARK}git |'; true`)
  const [at] = marked(said, 'at')
  if (at === undefined) return null
  const git = new Set(marked(said, 'git'))
  const names = marked(said, 'in').filter((name) => !name.startsWith('.'))
  return { path: at, git: git.has('.git'), folders: names.map((name) => ({ name, git: git.has(`${name}/.git`) })) }
}

const marked = (said: string, what: string): string[] => {
  const start = `${MARK}${what} `
  return said.split(/\r?\n/).filter((line) => line.startsWith(start)).map((line) => line.slice(start.length))
}
