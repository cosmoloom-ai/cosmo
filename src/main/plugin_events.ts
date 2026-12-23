import { status } from '../core/pane_api'
import * as runtime from '../core/plugin_runtime'
import type { Event } from '../core/plugins'
import * as plugins from '../core/plugins'
import { Store } from '../core/store'
import { Home } from '../core/user_plugins'
import { FLOATING } from '../shared/terminals'
import type { App } from './app'

type Vars = Record<string, string>
/** What of a workspace was there when last looked. */
interface Known {
  terminals: Set<string>
  /** The status of each session. */
  sessions: Map<string, string>
}

const varsOf = (vars: Record<string, string | null | undefined>): Vars => Object.fromEntries(Object.entries(vars).filter((entry): entry is [string, string] => Boolean(entry[1])))

/**
 * Tells plugins what happens to workspaces, terminals and sessions; what sessions themselves have to tell, the core does. What was there
 * when Cosmo started is not new. `restored`: the workspaces of the last time are back.
 */
export function tellPlugins(app: Pick<App, 'workspaces' | 'terminals' | 'sessions'>, restored: Promise<unknown>): void {
  const { workspaces, terminals, sessions } = app
  const known = new Map<string, Known>()
  let active: string | null = null
  let started = false
  const fire = (root: string, event: Event, vars: Parameters<typeof varsOf>[0] = {}): void => void plugins.fire(new Store(root), root, event, varsOf(vars))
  const statusOf = (root: string, id: string): string | null => {
    const run = sessions.run(root, id)
    return run && status(run.state, run.unseen)
  }
  const see = (root: string): Known => ({
    terminals: new Set(terminals.of(root).list().map(({ id }) => id)), sessions: new Map(sessions.of(root).runs().map(({ id }) => [id, statusOf(root, id)!]))
  })

  const compare = (): void => {
    const roots = new Set(workspaces.all().map(({ root }) => root))
    for (const root of roots) {
      if (known.has(root)) continue
      known.set(root, see(root))
      if (started) fire(root, 'workspace.created', { label: workspaces.find(root)?.ws.name() })
    }
    for (const root of [...known.keys()].filter((one) => !roots.has(one))) {
      known.delete(root)
      fire(root, 'workspace.closed')
    }
    const before = active
    active = workspaces.onScreen
    if (started && active !== null && active !== before) fire(active, 'workspace.focused')
  }

  workspaces.on('change', compare)
  terminals.on('change', ({ root }) => {
    const seen = root === FLOATING ? undefined : known.get(root)
    if (!seen) return
    for (const { id, entry: { cwd } } of terminals.of(root).list()) {
      if (seen.terminals.has(id)) continue
      seen.terminals.add(id)
      fire(root, 'pane.created', { pane_id: id, kind: 'terminal', cwd })
    }
  })
  terminals.on('closed', ({ root, id }) => {
    if (known.get(root)?.terminals.delete(id)) fire(root, 'pane.closed', { pane_id: id, kind: 'terminal' })
  })
  sessions.on('run', ({ root, id }) => {
    const seen = known.get(root)?.sessions
    if (!seen) return
    const [run, now, before] = [sessions.run(root, id), statusOf(root, id), seen.get(id)]
    if (!run || now === null) {
      if (seen.delete(id)) fire(root, 'pane.closed', { pane_id: id, kind: 'agent' })
      return
    }
    if (now === before) return
    seen.set(id, now)
    const { agent, title, cwd } = run
    if (before === undefined) fire(root, 'pane.created', { pane_id: id, kind: 'agent', cwd, agent })
    // Before it starts there is nothing to say of it.
    if (now !== 'unknown') fire(root, 'pane.agent_status_changed', { pane_id: id, agent_status: now, agent, title, cwd })
  })

  void restored.then(() => {
    compare()
    started = true
    runtime.runStartup(Home.user(), active === null ? { source: 'startup' } : runtime.Context.forWorkspace(active, 'startup'))
  })
}
