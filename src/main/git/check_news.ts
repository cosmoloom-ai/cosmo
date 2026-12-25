import { load } from '../../core/worktree_meta'
import type { Messages } from '../messages'
import { text } from '../text'
import type { Git } from './index'
import { repositoryOf } from './places'
import type { PullFollows } from './pull_follow'

/** Says that checks of a pull request failed: whoever opened it went on to something else. Not of a worktree the user silenced, and not where an agent repairs them. */
export function tellOfChecks({ pulls, workspaces }: Git, follows: PullFollows, messages: Messages): void {
  pulls.on('failed', async ({ root, top, pull: { number, title, checks } }) => {
    const open = workspaces.find(root)
    if (!open || load(open.ws.store).get(top).muted || follows.all(open.root).some((one) => one.on && one.number === number)) return
    const repository = await repositoryOf(open.root, top).catch(() => '')
    const item = `${repository && `${repository}/`}github:${number}`
    messages.tell({ title: text('pr.checks_failed', { n: number, count: checks.failed }), detail: title, tone: 'err', on: { root: open.root, page: { place: 'git', view: 'pulls', item } } })
  })
}
