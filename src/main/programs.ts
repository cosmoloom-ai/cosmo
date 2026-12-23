import { Level } from '../core/attention'
import type { RunInfo } from '../core/orchestrator'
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

const alive = (session: { pid(): number | null; tryWait(): boolean | null } | null): number | null => (session?.tryWait() === null ? session.pid() : null)
