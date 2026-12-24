import type { Desk, Methods, Params } from '../method'

/** `task.…`: work that the agent of a session hands to others. */
export function taskMethods({ app, rooms }: Desk): Methods {
  /** The session that asks, and its workspace's orchestrator. */
  const asking = (params: Params) => {
    const { root, run } = rooms.agent(params.need('from'))
    return { from: run.id, sessions: app.sessions.of(root) }
  }
  return {
    'task.start'(params) {
      const { from, sessions } = asking(params)
      return sessions.delegate(from, {
        task: params.need('task'), title: params.text('title'), to: params.text('to'), agent: params.text('agent'), model: params.text('model'), effort: params.text('effort'), worktree: params.is('worktree'), after: params.texts('after')
      })
    },
    'task.list'(params) {
      const { from, sessions } = asking(params)
      return { tasks: sessions.delegated(from) }
    },
    'task.read'(params) {
      const { from, sessions } = asking(params)
      return sessions.readDelegated(from, params.need('id'))
    },
    'task.send'(params) {
      const { from, sessions } = asking(params)
      sessions.tellDelegated(from, params.need('id'), params.need('message'))
      return {}
    },
    'task.stop'(params) {
      const { from, sessions } = asking(params)
      sessions.stopDelegated(from, params.need('id'))
      return {}
    }
  }
}
