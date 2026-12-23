/**
 * Worktrees: one folder per branch, outside the repository (`~/.cosmo/worktrees/<repo>-<hash>/<branch>` unless the user chose another
 * place). Cosmo creates, lists, opens and removes them; agents commit, push and open pull requests themselves.
 *
 * The list comes from git's own files, so worktrees made by hand or by another tool show up too, and listing starts no process.
 */
export { create, defaultBase, freePathFor, repoDir, taskBranchName } from './worktrees/create'
export { findBranch, list, type WorktreeInfo } from './worktrees/list'
export { projectIn } from './worktrees/project'
export { checkRemoval, inspectRemoval, type Removal, remove, type Removed } from './worktrees/remove'
export { type Status, withStatus } from './worktrees/status'
