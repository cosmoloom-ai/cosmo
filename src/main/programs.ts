import { Level } from '../core/attention'
import type { RunInfo } from '../core/orchestrator'
import { attribute, type Listener, listeners, type WorkspacePort } from '../core/ports'
import { processTable, type ProcessTable } from '../core/process_table'
import type { Owner } from '../shared/programs'
import { FLOATING } from '../shared/terminals'
import type { App } from './app'
import { STATUS } from './work'

/** A program Cosmo runs for the user: everything it starts stands under this process. */
export interface Running {
  owner: Owner
  pid: number
  cwd: string
  /** The session that started this one. */
  parent: string | null
}

export const ownerKey = ({ kind, root, id }: Pick<Owner, 'kind' | 'root' | 'id'>): string => `${kind} ${root} ${id}`

export const sessionOwner = (root: string, run: RunInfo): Owner => ({ kind: 'session', root, id: run.id, title: run.title, n: null, agent: run.agent, status: STATUS[Level.of(run)] })

/** The agents and the terminals that run now, in the order they are listed. */
export function runningPrograms({ sessions, terminals }: Pick<App, 'sessions' | 'terminals'>): Running[] {
  const agents = sessions.all().flatMap(({ root, orchestrator }) => orchestrator.runs().flatMap((run): Running[] => {
    const pid = orchestrator.pid(run.id)
    return pid === null ? [] : [{ owner: sessionOwner(root, run), pid, cwd: run.cwd, parent: run.parent }]
  }))
  const shells = [...sessions.all().map(({ root }) => root), FLOATING].flatMap((root) => terminals.list(root).terminals.flatMap(({ id, n, name, title, agent, cwd }): Running[] => {
    const pid = alive(terminals.session({ root, id }))
    return pid === null ? [] : [{ owner: { kind: 'terminal', root, id, title: name ?? agent?.label ?? title, n, agent: agent?.kind ?? null, status: agent?.status ?? null }, pid, cwd, parent: null }]
  }))
  return [...agents, ...shells]
}

/** `pid` and what stands over it, the nearest first. */
export function ancestors(table: ProcessTable, pid: number): number[] {
  const found = [pid]
  for (let at = table.get(pid); at && at.ppid > 1 && !found.includes(at.ppid); at = table.get(at.ppid)) found.push(at.ppid)
  return found
}

/**
 * Windows does not tell in which folder a program runs, and `node server.js` names none: what listens under a terminal or an agent of
 * Cosmo was started in the folder of that one.
 */
export function startedIn(running: readonly Running[], found: readonly Listener[], table: ProcessTable): Map<number, string> {
  const folders = new Map(running.map(({ pid, cwd }) => [pid, cwd]))
  return new Map(found.flatMap(({ pid, cwd }) => {
    const from = pid !== null && cwd === null && ancestors(table, pid).map((id) => folders.get(id)).find(Boolean)
    return from ? [[pid, from] as const] : []
  }))
}

/** What listens now for `folders`, Cosmo itself left out: it may have been started with one of them. */
export async function portsOf(app: Pick<App, 'sessions' | 'terminals'>, folders: readonly string[]): Promise<WorkspacePort[]> {
  const found = (await listeners()).filter(({ pid }) => pid !== process.pid)
  return attribute(found, folders, process.platform === 'win32' ? startedIn(runningPrograms(app), found, await processTable()) : undefined)
}

const alive = (session: { pid(): number | null; tryWait(): boolean | null } | null): number | null => (session?.tryWait() === null ? session.pid() : null)
