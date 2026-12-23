import { checkoutState, currentBranch } from '../git'
import { linesOf, readBounded } from '../git/read'
import { inIndex, operation, run, stage, unstage } from '../git_ops'
import { userAsked } from '../git_trust'
import { commitAll } from '../source_control'
import { amend, commit } from '../source_control/steps'

/** A commit made just now. */
export interface Made {
  hash: string
  subject: string
  files: number
  /** Takes it back and leaves the files and what was staged as they were; null for a merge, which cannot be put back like that. */
  undo: (() => Promise<void>) | null
}

const literal = (file: string): string => `:(top,literal)${file}`

/**
 * Commit what is staged, or everything when nothing is. With `only` those files as they are now, and nothing else: what others staged in
 * the same folder stays staged. One that fails, as a check of the repository can make it, leaves staged what was staged before.
 */
export const commitFiles = (top: string, message: string, only: readonly string[] | null): Promise<Made> =>
  userAsked(async () => {
    const [before, paused] = [await checkoutState(top), operation(top)]
    const staged = new Set(before.changes.filter(inIndex).map(({ path }) => path))
    const added = only ? only.filter((file) => !staged.has(file)) : staged.size > 0 ? [] : null
    try {
      if (only) {
        if (!message.trim()) throw new Error('enter a commit message')
        await stage(top, only)
        await commit(top, ['-m', message.trim(), '--', ...only.map(literal)])
      } else await commitAll(top, message)
    } catch (e) {
      if (!paused) await takeOut(top, before.head, added).catch(() => {})
      throw e
    }
    const [hash = '', ...lines] = (await readBounded(top, ['log', '-1', '--format=%H%n%s', '--name-only', '--root', '-m', '--first-parent'])).split('\n')
    const files = lines.slice(1).filter(Boolean).length
    return { hash, subject: lines[0] ?? '', files, undo: paused ? null : () => undo(top, hash, before.head, added) }
  })

/** Folds what is staged into the last commit, with these words; what comes back puts the commit before back, and what was staged as it was. */
export const amendLast = (top: string, message: string): Promise<() => Promise<void>> =>
  userAsked(async () => {
    const { head: before } = await checkoutState(top)
    await amend(top, message)
    const { head: after } = await checkoutState(top)
    return () =>
      userAsked(async () => {
        await mayTakeBack(top, after!)
        await run(top, ['reset', '-q', '--soft', before!])
      })
  })

/** A commit that others have, or that others stand on, stays. */
async function mayTakeBack(top: string, hash: string): Promise<void> {
  const { head, upstream, ahead } = await checkoutState(top)
  if (head !== hash) throw new Error('there is a newer commit on this branch')
  if (upstream !== null && ahead === 0) throw new Error('the commit is already pushed')
}

/** Unstages the files that were staged for a commit; null: all of them. `parent`: the commit before it, null when there is none. */
async function takeOut(top: string, parent: string | null, added: readonly string[] | null): Promise<void> {
  if (added !== null) await unstage(top, added)
  else await run(top, parent === null ? ['rm', '-r', '-q', '--cached', '.'] : ['reset', '-q'])
}

const undo = (top: string, hash: string, parent: string | null, added: readonly string[] | null): Promise<void> =>
  userAsked(async () => {
    await mayTakeBack(top, hash)
    if (parent !== null) await run(top, ['reset', '-q', '--soft', parent])
    else await run(top, ['update-ref', '-d', `refs/heads/${await currentBranch(top)}`])
    await takeOut(top, parent, added)
  })

/** Whether a branch ever moved after it was made: a branch with nothing of its own is then merged, not new. */
export async function hasMoved(top: string, branch: string): Promise<boolean> {
  const moves = linesOf(await readBounded(top, ['reflog', 'show', '--format=%H', '-n', '2', `refs/heads/${branch}`, '--']).catch(() => ''))
  return moves.length > 1
}
