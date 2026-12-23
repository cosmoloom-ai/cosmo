import { which } from './process'

/** git as Cosmo reads it to show it. What changes a repository is in `git_ops`. */
export { type ChangedFile, checkoutState, type CheckoutState, FileChange, isCosmoState, sessionChanges, status } from './git/changes'
export { diffSince, isImagePath, type DiffLine, type LineKind, MAX_TEXT_FILE, parseDiff, readFile, showBytes } from './git/diff'
export { type Commit, commitDetail, type CommitDetail, commitFileDiff, log, reachable } from './git/history'
export * from './git/places'
export { linesOf, readBounded } from './git/read'
export * from './git/refs'
export * from './git/worktrees'
export { asking, askedIf, isNotTrusted, mainRepository, mayRead, mayRun, NotTrusted, repositoryPlaces, userAsked } from './git_trust'
export { canonical, inside, samePath } from './util/paths'

/** Is git installed? */
export const available = (): boolean => which('git') !== null
