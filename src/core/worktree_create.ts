/**
 * Creating a worktree as the user asks for it: in the background with progress, Cancel and Retry; from the default base, a branch, a
 * remote branch (fetched first), a commit or a pull request; named by the user, by an issue, or after a sea creature. Also the notice
 * that the local base branch has commits its remote lacks, with Sync and Undo.
 */
export { baseDivergence, type Divergence, syncBase, undoSync } from './worktree_create/base_sync'
export { cancel, type CreateRequest, dismiss, type Job, jobs, type JobState, markHandled, onChange, retry, start } from './worktree_create/jobs'
export { branchFromName, expandShortcodes, shortcodeMatches, typingShortcode } from './worktree_create/names'
export { type CardPr, cardPrs, openPulls, parsePrRef } from './worktree_create/pull_requests'
export { type RefChoice, type RefKind, searchRefs } from './worktree_create/start_points'

import { userAsked } from './git'
import { run } from './git_ops'
import { reason } from './util/paths'

/** Delete branches git kept because they are merged nowhere. Returns those that could not be deleted, and why. */
export const forceDeleteBranches = (root: string, branches: readonly string[]): Promise<[branch: string, why: string][]> =>
  userAsked(async () => {
    const failed: [string, string][] = []
    for (const branch of branches) await run(root, ['branch', '-D', '--', branch]).catch((e: unknown) => failed.push([branch, reason(e)]))
    return failed
  })
