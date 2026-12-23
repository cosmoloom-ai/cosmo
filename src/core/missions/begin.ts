import { isTrusted } from '../config/workspace_trust'
import * as git from '../git'
import { t } from '../i18n'
import * as missions from '../missions'
import type { Store } from '../store'
import * as worktrees from '../worktrees'
import * as progress from './progress'

/** The user's yes to a plan: from now on the app starts agents for it. Its branch gets a name nobody has, and begins where the user is now. */
export async function begin({ root, store }: { root: string; store: Store }, id: string): Promise<void> {
  if (!isTrusted(root)) throw new Error(t('mission.not_trusted'))
  if (!(await git.userAsked(() => git.isInRepository(root)))) throw new Error(t('mission.needs_git'))
  const [taken, current] = await git.userAsked(async () => [await git.branches(root), await git.currentBranch(root)] as const)
  missions.edit(store, id, (mission) => {
    if (!mission.base) mission.base = current ?? ''
    if (taken.includes(mission.branch)) mission.branch = worktrees.taskBranchName(mission.title, taken)
    progress.approve(mission)
  })
}
