import fsp from 'node:fs/promises'
import path from 'node:path'
import { AppConfig } from '../config'
import * as git from '../git'
import { t } from '../i18n'
import { reason } from '../util/paths'
import * as worktrees from '../worktrees'
import type { Sessions } from './sessions'
import type { RunSpec } from './types'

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
  if (spec.placement !== 'worktree') return at(root)
  const hasGit = await git.isInRepository(root)
  if (!hasGit && spec.base !== null) throw new Error(t('session.worktree_needs_git'))
  if (!hasGit) return { cwd: root, branch: null, note: 'Not in a git repository; running in the main folder.', fresh: false }

  const branch = worktrees.taskBranchName(spec.title, await git.branches(root))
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

