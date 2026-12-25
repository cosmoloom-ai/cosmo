import { readingsIn } from '../../../core/diagrams'
import { currentBranch, headCommit } from '../../../core/git'
import { PARTS } from '../../../core/design_updates'
import { knowledge } from '../../../core/knowledge'
import { invalid } from '../../../core/pane_api/errors'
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
    async 'design.updates'(params, request) {
      const root = rooms.workspace(params.text('workspace'), request.workspace)
      const [named, on] = [params.text('part'), params.get('on')]
      if (named !== null) {
        const part = PARTS.find((one) => one === named)
        if (!part || typeof on !== 'boolean') throw invalid(`\`part\` is one of ${PARTS.join(', ')}, and \`on\` is true or false`)
        await app.designUpdates.choose(root, part, on)
      }
      return app.designUpdates.choices(root)
    },
    async 'pull.follow'(params, request) {
      const root = rooms.workspace(params.text('workspace'), request.workspace)
      const [number, on, cwd] = [params.number('number'), params.get('on'), params.text('cwd') ?? root]
      if (number !== null) {
        if (typeof on !== 'boolean') throw invalid('`on` is true or false')
        const { checkouts } = app.git
        const key = { root, cwd: checkouts.mainOf(root, checkouts.top(cwd)), number }
        await (on ? app.follows.start(key) : app.follows.end(key))
      }
      return app.follows.all(root)
    },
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
