import fs from 'node:fs'
import path from 'node:path'
import { checkoutState, FileChange } from './git/changes'
import { operation } from './git/operation'
import { allButCosmo, readBounded, safeRev } from './git/read'
import { refs } from './git/refs'
import { NET_LIMIT, run } from './git/write'
import { userAsked } from './git_trust'

/** What the user does to a repository in Source Control and the commit graph, apart from commit, push and pull requests. */
export { isGeneratedPath, isTestPath, type Lines, lineTotals, LineTotals } from './git/line_totals'
export { abortOperation, continueOperation, operation, Operation } from './git/operation'
export { type GitOptions, LOCAL_LIMIT, NET_LIMIT, run, tellingLine } from './git/write'

/** A read of the user's checkout that may fail: then nothing is known. */
const ask = async (cwd: string, args: string[]): Promise<string> => (await readBounded(cwd, args).catch(() => '')).trim()

// ---- the panel's file groups ----

const CONFLICTS: Record<string, string> = {
  UU: 'Both modified', AA: 'Both added', DD: 'Both deleted', AU: 'Added by us', UA: 'Added by them', DU: 'Deleted by us', UD: 'Deleted by them'
}

export const isConflict = (code: string): boolean => code in CONFLICTS
/** A conflict's kind in words. */
export const conflictLabel = (code: string): string => CONFLICTS[code] ?? 'Conflict'
/** Listed under "Staged Changes". */
export const inIndex = (change: FileChange): boolean => FileChange.staged(change) && !isConflict(change.code)
/** Listed under "Changes", untracked files too. */
export const inWorktree = ({ code }: FileChange): boolean => code[1] !== ' ' && !isConflict(code)

// ---- staging ----

/** A path from the panel, only if it stays inside the checkout. */
function safePath(file: string): string {
  if (!file.trim() || path.isAbsolute(file) || path.win32.isAbsolute(file) || /^[a-z]:/i.test(file) || file.split(/[/\\]/).includes('..')) {
    throw new Error(`${file} is outside the worktree`)
  }
  return file
}

async function onPaths(cwd: string, verb: string[], paths: readonly string[]): Promise<void> {
  if (paths.length > 0) await run(cwd, ['--literal-pathspecs', ...verb, '--', ...paths.map(safePath)])
}

/** Stage files, deleted ones too. */
export const stage = (cwd: string, paths: readonly string[]): Promise<void> => userAsked(() => onPaths(cwd, ['add', '-A'], paths))

/** Stage every change but Cosmo's own folder. */
export const stageAll = (cwd: string): Promise<string> => userAsked(async () => run(cwd, ['add', '-A', ...(await allButCosmo(cwd))]))

/** Take files out of the index, keeping their edits. */
export const unstage = (cwd: string, paths: readonly string[]): Promise<void> => userAsked(() => onPaths(cwd, ['reset', '-q'], paths))

/**
 * Drop a file's changes in the working tree: a tracked file returns to its staged or committed content, an untracked one
 * is removed. A repository of its own in an untracked folder is refused or kept: its whole history would go.
 */
export const discard = (cwd: string, file: string): Promise<void> =>
  userAsked(async () => {
    const tracked = await readBounded(cwd, ['--literal-pathspecs', 'ls-files', '--', safePath(file)])
    if (tracked.trim()) return onPaths(cwd, ['restore', '--worktree'], [file])
    if (fs.existsSync(path.join(cwd, file, '.git'))) {
      throw new Error(`${file} is a separate Git repository; delete it yourself if you mean to`)
    }
    // A single `-f`: git leaves repositories deeper inside alone unless forced twice.
    await onPaths(cwd, ['clean', '-fdx'], [file])
  })

// ---- amending and rewritten history ----

/** The upstream already has HEAD: amending would rewrite what others may have. */
export const headPushed = async (cwd: string): Promise<boolean> => (await ask(cwd, ['rev-list', '--count', '@{u}..HEAD', '--'])) === '0'

/** The last commit's message. */
export const headMessage = (cwd: string): Promise<string> => ask(cwd, ['log', '-1', '--format=%B'])

/** Every commit only the upstream has is a copy of one we have (after a rebase or an amend). */
export async function behindPatchEquivalent(cwd: string): Promise<boolean> {
  // Prints how many are not copies, and how many are.
  return /^0\t[1-9]/.test(await ask(cwd, ['rev-list', '--count', '--cherry-mark', '--right-only', 'HEAD...@{u}', '--']))
}

/**
 * Push over the rewritten copies, and over nothing else: what the remote branch is taken for is looked at here once more, as a fetch
 * in between may have brought somebody's commits, and git refuses when the remote has moved on from that.
 */
export const forcePushWithLease = (cwd: string, signal?: AbortSignal): Promise<string> =>
  userAsked(async () => {
    const seen = await ask(cwd, ['rev-parse', '--verify', '--end-of-options', '@{u}^{commit}'])
    const there = await ask(cwd, ['for-each-ref', '--format=%(upstream:remoteref)', `refs/heads/${await ask(cwd, ['symbolic-ref', '--short', 'HEAD'])}`])
    if (!seen || !there || !(await behindPatchEquivalent(cwd))) throw new Error('the branch on the remote has commits that this one does not have')
    return run(cwd, ['push', `--force-with-lease=${there}:${seen}`], { limit: NET_LIMIT, signal })
  })

// ---- branches ----

/** Switch to a local branch, or to a remote one through the local branch that tracks it (made when missing). */
export const switchBranch = (cwd: string, name: string): Promise<string> =>
  userAsked(async () => {
    const { branches, remotes } = await refs(cwd)
    const branch = name.trim()
    const isLocal = (b: string): boolean => branches.some((ref) => ref.name === b)
    if (isLocal(branch)) return run(cwd, ['switch', branch])
    if (!remotes.some((ref) => ref.name === branch)) throw new Error(`no branch named ${branch}`)
    const local = branch.slice(branch.indexOf('/') + 1)
    return run(cwd, isLocal(local) ? ['switch', local] : ['switch', '--track', branch])
  })

// ---- the graph's actions ----

/** Check out a local branch, or any other revision detached. */
export const checkout = (cwd: string, rev: string): Promise<string> =>
  userAsked(async () => {
    const what = safeRev(rev)
    const isBranch = (await refs(cwd)).branches.some((ref) => ref.name === what)
    return run(cwd, isBranch ? ['switch', what] : ['switch', '--detach', what])
  })

/** Apply a commit onto HEAD; a conflict leaves the cherry-pick waiting. */
export const cherryPick = (cwd: string, hash: string): Promise<string> => userAsked(async () => run(cwd, ['cherry-pick', safeRev(hash)]))

/** Whether `change` went through; false when it stopped on conflicts, which wait to be solved in the checkout. */
export async function wentThrough(cwd: string, change: () => Promise<unknown>): Promise<boolean> {
  if (operation(cwd)) throw new Error('finish or give up what waits in this folder first')
  try {
    await change()
    return true
  } catch (e) {
    if (operation(cwd) && (await checkoutState(cwd)).changes.some(({ code }) => isConflict(code))) return false
    throw e
  }
}

/** Commit the reverse of a commit, with git's own message. */
export const revert = (cwd: string, hash: string): Promise<string> => userAsked(async () => run(cwd, ['revert', '--no-edit', safeRev(hash)]))
