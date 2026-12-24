import { readingsIn } from '../../../core/diagrams'
import { currentBranch, headCommit } from '../../../core/git'
import { knowledge } from '../../../core/knowledge'
import type { Desk, Methods, Params } from '../method'

/** `project.…`: what Cosmo knows about the project an agent works in. */
export function projectMethods({ app, rooms }: Desk): Methods {
  /** The session that asks, its folder (perhaps a worktree) and its workspace. */
  const asking = (params: Params) => {
    const { root, run } = rooms.agent(params.need('from'))
    if (!app.settings.get().project_context) throw new Error('The user turned the index of the project off: search the files.')
    return { root, run, cwd: run.cwd || root }
  }
  return {
    async 'project.look_up'(params) {
      const { root, cwd } = asking(params)
      const find = params.need('find')
      const drawn = await readingsIn(app.workspaces.get(root).ws.store, find)
      return drawn.length > 0 ? drawn.join('\n\n') : knowledge.lookUp(cwd, root, find)
    },
    async 'project.decide'(params) {
      const { root, run, cwd } = asking(params)
      const [commit, branch] = await Promise.all([headCommit(cwd), currentBranch(cwd)])
      await knowledge.remember(cwd, root, { kind: 'decision', title: params.need('title'), text: params.text('why') ?? '', files: params.texts('files'), commit, branch, session: run.id })
      return {}
    }
  }
}
