import { MethodError, type Request } from '../../../core/control'
import { RunState, type RunInfo } from '../../../core/orchestrator'
import { specOf } from '../../../core/providers/specs'
import { fields, list } from '../../../core/util/fields'
import { inside } from '../../../core/util/paths'
import type { AgentUse, Caller } from '../../browser/agent'
import { COMMANDS } from '../../browser/agent_commands'
import { type Desk, type Methods, Params } from '../method'

/** `cosmo browser …`: an agent works in the browser of its own task, in front of the user. */
export function browserMethods({ app }: Desk): Methods {
  const folderOf = (root: string, run: RunInfo): string => run.cwd || root

  /** The session that asks and its browser. Who is no session, a person in a terminal, has the browser of the folder they are in. */
  const who = (params: Params, { workspace }: Request): { use: AgentUse; caller: Caller } => {
    const id = params.text('session')
    const roots = app.workspaces.all().map(({ root }) => root)
    if (id !== null) {
      const root = roots.find((one) => app.sessions.run(one, id))
      const run = root && app.sessions.run(root, id)
      if (!root || !run) throw new MethodError('not_found', `session ${id} not found`)
      return { use: app.browsers.useOf({ root, cwd: folderOf(root, run) }), caller: { session: id, agent: run.agent, name: specOf(run.agent).name, mayAct: run.permission !== 'plan' } }
    }
    const folder = params.text('folder') ?? workspace ?? ''
    const root = roots.filter((one) => inside(folder, one)).sort((a, b) => b.length - a.length)[0]
    const known = roots.flatMap((one) => app.sessions.of(one).runs().map((run) => ({ root: one, run, cwd: folderOf(one, run) }))).filter(({ cwd }) => inside(folder, cwd)).sort((a, b) => b.cwd.length - a.cwd.length)
    const nearest = known[0] ?? (root ? { root, cwd: root } : null)
    if (!nearest) throw new MethodError('no_workspace', 'no open workspace has this folder')
    // An agent that does not say who it is may do no more than the most careful one that works there.
    const careful = known.some(({ cwd, run }) => cwd === nearest.cwd && run.permission === 'plan' && RunState.isLive(run.state))
    return { use: app.browsers.useOf({ root: nearest.root, cwd: nearest.cwd }), caller: { session: '', agent: '', name: 'cosmo browser', mayAct: !careful } }
  }

  const single: Methods = Object.fromEntries(Object.keys(COMMANDS).map((name) => [`browser.${name}`, (params: Params, request: Request, gone: AbortSignal) => {
    const { use, caller } = who(params, request)
    return use.run(caller, name, params, gone)
  }]))
  return {
    ...single,
    'browser.steps': (params, request, gone) => {
      const { use, caller } = who(params, request)
      return use.steps(caller, list(params.get('steps'), fields).map(({ action, ...rest }) => ({ action: String(action), params: new Params(rest) })), gone)
    }
  }
}
