import fs from 'node:fs/promises'
import { identify, isRunner, lookup, stem, words } from './foreground/identify'
import { commandLines, type Process, type ProcessTable, processTable } from './process_table'

export { lookup } from './foreground/identify'

/** The agent in a terminal's foreground. */
export interface Found {
  /** Its name in the screen rules (`claude`, `codex`, `agy`…). */
  agent: string
  pid: number
  /** What told it: the process' name, or the `COSMO_AGENT` hint. */
  process: string
  /** Named by `COSMO_AGENT`, which a wrapper sets (`COSMO_AGENT=claude sandbox-run -- claude`). */
  hinted: boolean
}

/** What a terminal's shell runs. */
export type Foreground =
  /** Nothing: it is at its prompt. */
  | { kind: 'shell' }
  | { kind: 'agent'; value: Found }
  /** Something else (a build, an editor), or it cannot be told. */
  | { kind: 'other' }

const SHELL: Foreground = { kind: 'shell' }
const OTHER: Foreground = { kind: 'other' }
const HINT = 'COSMO_AGENT'

/** What was read about a process on top of the table. */
export interface Details {
  argv: string[] | null
  /** The agent its environment names. */
  hint: string | null
}

type Known = ReadonlyMap<number, Details>

/** What each of the `shells` (process ids) runs in its foreground, from one look at the processes. */
export async function probe(shells: readonly number[]): Promise<Map<number, Foreground>> {
  if (!shells.length) return new Map()
  const table = await processTable()
  const byTree = process.platform === 'win32'
  const jobs = shells.map((shell) => (byTree ? table.tree(shell).filter((pid) => pid !== shell && isRunner(table.get(pid)!.name)) : members(table, shell)))
  const details = await read(table, jobs.flat())
  return new Map(shells.map((shell) => [shell, byTree ? selectTree(shell, table, details) : selectJob(shell, table, details)]))
}

/** Command lines of processes older than this are kept: young ones still turn into the program they start. */
const SETTLED_MS = 5_000
const settled = new Map<number, { process: Process; details: Details }>()

async function read(table: ProcessTable, pids: readonly number[]): Promise<Known> {
  for (const [pid, { process }] of settled) if (table.get(pid)?.started !== process.started || table.get(pid)?.name !== process.name) settled.delete(pid)
  const missing = pids.filter((pid) => !settled.has(pid))
  const found = process.platform === 'linux' ? await readLinux(missing) : await readLines(missing)
  const known = new Map(pids.flatMap((pid) => (settled.has(pid) ? [[pid, settled.get(pid)!.details] as const] : [])))
  for (const [pid, details] of found) {
    known.set(pid, details)
    const process = table.get(pid)!
    if (Date.now() - process.started > SETTLED_MS) settled.set(pid, { process, details })
  }
  return known
}

async function readLines(pids: readonly number[]): Promise<Known> {
  const lines = await commandLines(pids)
  return new Map([...lines].map(([pid, line]) => [pid, { argv: words(line), hint: null }]))
}

async function readLinux(pids: readonly number[]): Promise<Known> {
  const text = (pid: number, file: string): Promise<string> => fs.readFile(`/proc/${pid}/${file}`, 'utf8').catch(() => '')
  const details = await Promise.all(
    pids.map(async (pid): Promise<Details> => {
      // Reading the command line of a process that waits for a device can hang.
      const state = /\) ([A-Z]) [^)]*$/.exec(await text(pid, 'stat'))?.[1]
      if (!state || 'DZX'.includes(state)) return { argv: null, hint: null }
      const [line, environment] = await Promise.all([text(pid, 'cmdline'), text(pid, 'environ')])
      const argv = line.split('\0').filter(Boolean)
      return { argv: argv.length ? argv : null, hint: hintIn(environment) }
    })
  )
  return new Map(pids.map((pid, i) => [pid, details[i]!]))
}

/** The agent an environment (`NAME=value` with NUL between) names. */
export function hintIn(environment: string): string | null {
  const entry = environment.split('\0').find((line) => line.startsWith(`${HINT}=`))
  return entry ? lookup(entry.slice(HINT.length + 1)) : null
}

/** For systems that do not tell a terminal's foreground group: the newest group the shell started stands in. */
const childGroups = (): boolean => process.env.COSMO_PROCESS_DETECTION?.trim().toLowerCase() === 'child-groups'

/** The process group in the foreground of the shell's terminal; null when it cannot be told. */
function foregroundGroup(shell: Process, table: ProcessTable): number | null {
  if (shell.tpgid) return shell.tpgid
  if (!childGroups()) return null
  const groups = table.children(shell.pid).map((pid) => table.get(pid)!.pgid)
  return Math.max(shell.pgid, ...groups)
}

/** The processes in the shell's foreground, when that is not the shell itself. */
function members(table: ProcessTable, shell: number): number[] {
  const process = table.get(shell)
  const group = process && foregroundGroup(process, table)
  return !group || group === process.pgid ? [] : [...table.all()].filter((p) => p.pgid === group).map((p) => p.pid)
}

const agent = (p: Process, name: string, hinted: boolean): Foreground => ({
  kind: 'agent',
  value: { agent: name, pid: p.pid, process: hinted ? `${HINT}=${name}` : p.name, hinted }
})

/**
 * The agent in the foreground group of a shell's terminal (not on Windows). The strongest word counts: the hint of the
 * group's leader, the leader itself, the hint of another member, then a member started under another name (a wrapper), a
 * program, a script.
 */
export function selectJob(shell: number, table: ProcessTable, details: Known): Foreground {
  const process = table.get(shell)
  const group = process && foregroundGroup(process, table)
  if (!group) return OTHER
  if (group === process.pgid) return SHELL
  let best: [strength: number, found: Foreground] = [0, OTHER]
  for (const p of table.all()) {
    if (p.pgid !== group) continue
    const { argv, hint } = details.get(p.pid) ?? { argv: null, hint: null }
    const name = hint ?? identify({ name: p.name, argv })
    if (!name) continue
    const leads = p.pid === group
    const strength = hint ? (leads ? 6 : 4) : leads ? 5 : argv && stem(argv[0]!) !== stem(p.name) ? 3 : isRunner(p.name) ? 1 : 2
    if (strength > best[0]) best = [strength, agent(p, name, hint !== null)]
  }
  return best[1]
}

/** The agent among the processes under a shell (Windows): the outermost, when all others run under it. */
export function selectTree(shell: number, table: ProcessTable, details: Known): Foreground {
  if (!table.get(shell)) return OTHER
  const under = table.tree(shell).slice(1)
  if (!under.length) return SHELL
  const agents = under.flatMap((pid) => {
    const p = table.get(pid)!
    const name = identify({ name: p.name, argv: details.get(pid)?.argv ?? null })
    return name ? [{ p, name }] : []
  })
  const [top] = agents
  if (!top) return OTHER
  const below = new Set(table.tree(top.p.pid))
  // Two beside each other: neither has the terminal.
  return agents.every(({ p }) => below.has(p.pid)) ? agent(top.p, top.name, false) : OTHER
}
