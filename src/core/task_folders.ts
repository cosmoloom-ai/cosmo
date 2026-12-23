/**
 * Projects of several repositories, and task folders. A plain folder with Git repositories in it (`acme/api`, `acme/web`, a loose
 * `AGENTS.md`) is such a project. A new workspace in it is a task folder: one folder with a worktree on the same branch for every
 * repository, at the same place as in the project, and links to the project's other top-level entries, so agents started there read
 * and edit across all of them.
 */
export { create, type CreateRequest } from './task_folders/create'
export { containing, isTaskFolder, list, type MemberCheckout, read, TaskFolder, trusted } from './task_folders/manifest'
export { isMultiRepo } from './task_folders/members'
export { inspectRemoval, remove, type Removed } from './task_folders/remove'
export { asWorktrees, type MemberStatus, pushMember, status } from './task_folders/status'
