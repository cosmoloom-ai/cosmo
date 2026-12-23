/**
 * What happens in a repository's new worktrees, and before one is deleted. The settings come from `.cosmo/worktree.json` and from files
 * of the repository:
 *
 * - `cosmo.yaml`: `scripts.setup`, `scripts.archive`, `defaultTabs`, `worktree.sharedDirectories`. All or
 *   nothing: one that is malformed or too large is ignored, and the log says why.
 * - `.worktreeinclude`: git-ignored paths to copy, one per line.
 * - `conductor.json`: its `setup` and `archive` scripts, when the others have none.
 */
export { DefaultTab, scriptCommands, scriptText, WorktreeConfig, worktreeConfig, worktreeConfigAsWritten, withoutSetup } from './worktree_setup/config'
export { bringDependencies } from './worktree_setup/dependencies'
export { linkAndCopy, linkDir } from './worktree_setup/files'
export { prepareWorktree, runScripts, setupEnv } from './worktree_setup/scripts'
