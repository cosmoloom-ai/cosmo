import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { RunError } from '../process'
import { reason } from '../util/paths'
import { currentBranch } from './places'
import { readBounded } from './read'
import { run } from './write'

/** Longest that another worktree of the repository, which is only half made, is waited for. */
const PATIENCE_MS = 3000
const PAUSE_MS = 80

/**
 * Make a worktree at `folder` on `branch`: an existing one, or a new one from `base` (HEAD when null). Returns whether it
 * was made: false when `folder` already is that branch's checkout. A checkout of anything else there is an error, so that
 * a run never lands in another branch's worktree. When it fails, nothing of it stays.
 */
export async function createWorktree(root: string, folder: string, branch: string, base: string | null = null): Promise<boolean> {
  if (fs.existsSync(path.join(folder, '.git'))) {
    const present = await currentBranch(folder)
    if (present === branch) return false
    throw new Error(present ? `${folder} is already a checkout of ${present}, not ${branch}` : `${folder} already has a .git but is not a checkout git can read`)
  }
  // A tag or a commit of that name is no branch.
  const isThere = (): Promise<boolean> => readBounded(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false)
  const exists = await isThere()
  const add = async (known: boolean): Promise<void> => {
    // `--no-track`: a branch from `origin/main` must not have that as its upstream, or a plain push goes to main.
    const args = known ? [folder, branch] : ['--no-track', '-b', branch, folder, ...(base ? [base] : [])]
    await run(root, ['worktree', 'add', '--quiet', ...args], { brief: true })
  }
  try {
    const end = Date.now() + PATIENCE_MS
    for (let known = exists; ; known = await isThere()) {
      try {
        await add(known)
        break
      } catch (e) {
        // Git reads all worktrees first and stumbles over one that is being made beside this one. The branch may be there by then.
        if (!/\/commondir\b/.test(reason(e)) || Date.now() > end) throw e
        await sleep(PAUSE_MS)
      }
    }
  } catch (e) {
    // Status 128 is a refusal before anything was made: what is there then is someone else's. Later, a `post-checkout` hook of the
    // repository can still fail it, or the time limit.
    const { cause } = e as Error
    const made = cause instanceof RunError && cause.code !== 128 && fs.existsSync(path.join(folder, '.git'))
    if (made) await takeBack(root, folder, exists ? null : branch)
    throw new Error(`git worktree add failed: ${reason(e)}`, { cause: e })
  }
  return true
}

async function takeBack(root: string, folder: string, newBranch: string | null): Promise<void> {
  // Twice: one that is not finished is locked.
  await run(root, ['worktree', 'remove', '--force', '--force', folder]).catch(() => {})
  if (newBranch !== null) await run(root, ['branch', '-D', '--', newBranch]).catch(() => {})
}
