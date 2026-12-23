import fsp from 'node:fs/promises'
import path from 'node:path'
import { AppConfig } from '../config'
import * as git from '../git'
import { t } from '../i18n'
import { slug } from '../model'
import { reason } from '../util/paths'
import * as worktrees from '../worktrees'
import type { Sessions } from './sessions'
import { type RunSpec, RunState } from './types'

/** Where a run works. */
export interface Workdir {
  cwd: string
  branch: string | null
  /** For its log: why it is not where it was meant to be. */
  note: string | null
  /** The worktree was made just now: its setup has to run. */
  fresh: boolean
}

/** The folder (and branch) for a run. Worktrees go outside the repository; one the branch has already is used again. */
export async function workdirFor(sessions: Sessions, spec: RunSpec): Promise<Workdir> {
  const { root } = sessions.ws
  const at = async (cwd: string, note: string | null = null): Promise<Workdir> => ({ cwd, branch: await git.currentBranch(cwd), note, fresh: false })
  if (spec.cwd !== null) return at(spec.cwd)
  const crew = sessions.crewOf(spec)
  const ownPlace = !spec.is_leader && crew?.workplace === 'worktree'
  if (spec.placement !== 'worktree' && !ownPlace) return at(root)
  const hasGit = await git.isInRepository(root)
  if (!hasGit && spec.base !== null) throw new Error(t('session.worktree_needs_git'))
  if (!hasGit) return { cwd: root, branch: null, note: 'Not in a git repository; running in the main folder.', fresh: false }

  const branch = ownPlace ? `cosmo/${slug(crew.name)}/${slug(spec.seat.role)}` : await taskBranch(sessions, spec)
  const existing = await worktrees.findBranch(root, branch)
  if (existing) return { cwd: worktrees.projectIn(root, existing.path), branch, note: null, fresh: false }
  try {
    // A folder something else took is skipped: git would use it for this branch.
    const folder = await worktrees.freePathFor(AppConfig.worktreeBase(sessions.config), root, branch)
    await fsp.mkdir(path.dirname(folder), { recursive: true })
    const fresh = await git.createWorktree(root, folder, branch, spec.base)
    return { cwd: worktrees.projectIn(root, folder), branch, note: null, fresh }
  } catch (e) {
    if (spec.base !== null) throw e
    return { cwd: root, branch: null, note: `${reason(e)}; running in the main folder.`, fresh: false }
  }
}

/**
 * The branch an earlier run of the same task used, while it exists and nobody is at work there: several agents that do the same task side
 * by side would write over each other. Else a new one named after the title.
 */
async function taskBranch({ runs, ws }: Sessions, { task_id, title }: RunSpec): Promise<string> {
  const taken = await git.branches(ws.root)
  if (task_id !== null) {
    const earlier = [...runs.values()].filter((run) => run.spec.is_leader && run.spec.task_id === task_id).sort((a, b) => b.info.started - a.info.started)
    const branch = earlier.find((run) => run.info.branch !== null)?.info.branch
    const isBusy = [...runs.values()].some(({ info }) => info.branch === branch && RunState.isBusy(info.state))
    if (branch?.startsWith('cosmo/') && taken.includes(branch) && !isBusy) return branch
  }
  return worktrees.taskBranchName(title, taken)
}
