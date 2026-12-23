import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { branches, checkoutState, isCosmoState } from '../git'
import { run } from '../git_ops'
import { RunError } from '../process'
import { logWarn } from '../store'
import * as taskFolders from '../task_folders'
import { canonical, reason, samePath } from '../util/paths'
import { runScripts, type WorktreeConfig } from '../worktree_setup'
import { fireWorktree } from './hooks'
import { list, type WorktreeInfo } from './list'
import { projectIn } from './project'

/** What deleting a worktree would lose, shown before the user confirms. */
export interface Removal {
  /** Uncommitted changes: modified, staged and untracked paths. */
  dirty: string[]
  /** Git-ignored files and folders (a copied `.env`, `node_modules/`…), which git deletes without a word. */
  ignored: string[]
  /** Why git could not look: what would be lost is not known, so only a forced delete goes on. */
  unchecked: string | null
}

/** Look at a worktree, or a task folder, before deleting it. */
export async function inspectRemoval(folder: string): Promise<Removal> {
  const task = taskFolders.read(folder)
  if (task) return taskFolders.inspectRemoval(task)
  // Without its own `.git`, git would answer for a repository around the folder.
  if (!fs.existsSync(path.join(folder, '.git'))) return { dirty: [], ignored: [], unchecked: `${folder} has no .git` }
  try {
    const { changes } = await checkoutState(folder, { untracked: 'normal', ignored: true })
    const paths = (ignored: boolean): string[] => changes.filter((c) => (c.code === '!!') === ignored && !isCosmoState(c.path)).map((c) => c.path)
    return { dirty: paths(false), ignored: paths(true), unchecked: null }
  } catch (e) {
    return { dirty: [], ignored: [], unchecked: `git status: ${reason(e)}` }
  }
}

export interface Removed {
  /** The branch that has commits merged nowhere, so git kept it. */
  branch_kept: string | null
}

/** Fails for what `remove` would refuse and changes nothing: whoever stops the agents in it first asks here before that. */
export async function checkRemoval(root: string, folder: string, force: boolean): Promise<WorktreeInfo | undefined> {
  const entry = taskFolders.isTaskFolder(folder) ? undefined : (await list(root)).find((w) => samePath(canonical(w.path), canonical(folder)))
  if (entry?.is_main) throw new Error('the main checkout cannot be removed')
  if (entry?.locked) throw new Error('this worktree is locked (git worktree unlock)')
  if (!force && fs.existsSync(folder)) await refuseLoss(folder)
  return entry
}

/**
 * Remove a worktree; `force` also drops uncommitted changes, which the user was shown. With `deleteBranch` its branch goes too, but only
 * when it is merged. Cleanup removes some by itself, so where the user confirmed it the caller says so (`userAsked`).
 */
export async function remove(root: string, folder: string, cfg: WorktreeConfig, force: boolean, deleteBranch: boolean): Promise<Removed> {
  if (taskFolders.isTaskFolder(folder)) {
    // It goes with every member worktree in it.
    const { branches_kept } = await taskFolders.remove(folder, force)
    return { branch_kept: branches_kept.join(', ') || null }
  }
  const entry = await checkRemoval(root, folder, force)
  if (fs.existsSync(folder)) {
    // Only now that the folder will go.
    await archive(root, folder, cfg)
    await deleteCheckout(root, folder, force, entry !== undefined)
  }
  await run(root, ['worktree', 'prune']).catch(() => {})
  const branch = entry?.branch ?? null
  fireWorktree(root, 'worktree.removed', folder, branch)
  const gone = !deleteBranch || branch === null || (await deleteIfMerged(root, branch))
  return { branch_kept: gone ? null : branch }
}

async function refuseLoss(folder: string): Promise<void> {
  const { dirty, unchecked } = await inspectRemoval(folder)
  if (unchecked !== null) throw new Error(`could not check it for uncommitted changes (${unchecked})`)
  if (dirty.length) throw new Error('it has uncommitted changes')
}

/** Lines of a failed script's output that go to the log. */
const LOGGED_LINES = 100

async function archive(root: string, folder: string, cfg: WorktreeConfig): Promise<void> {
  const output: string[] = []
  const ran = await runScripts(root, projectIn(root, folder), cfg.archive, (line) => {
    output.push(line)
    if (output.length > LOGGED_LINES) output.shift()
  })
  if (!ran) logWarn(`archive script failed in ${folder}:\n${output.join('\n')}`)
}

export async function deleteCheckout(root: string, folder: string, force: boolean, registered: boolean): Promise<void> {
  try {
    await run(root, ['worktree', 'remove', ...(force ? ['--force'] : []), folder])
  } catch (e) {
    // Git forgets the worktree even when it cannot delete all of it (files held open a moment longer by an agent just stopped, or
    // written meanwhile), and refuses one that lost its `.git` in an earlier try. The rest of the folder is ours to delete then:
    // the user forced it, or it was checked above. Status 128 is a refusal before anything happened.
    const cause = (e as Error).cause
    const partly = cause instanceof RunError && cause.kind === 'failed' && cause.code !== 128
    if (!registered || !(partly || !fs.existsSync(path.join(folder, '.git')))) throw e
    await deleteFolder(folder)
  }
}

/** Delete a folder, trying again for some seconds while files in it are held open. */
export async function deleteFolder(folder: string): Promise<void> {
  try {
    await fsp.rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  } catch (e) {
    throw new Error(`could not delete ${folder}: ${reason(e)}`, { cause: e })
  }
}

/** Whether the branch is gone; git keeps one with commits merged nowhere. */
export const deleteIfMerged = (root: string, branch: string): Promise<boolean> =>
  run(root, ['branch', '-d', branch]).then(
    () => true,
    async () => !(await branches(root)).includes(branch)
  )
