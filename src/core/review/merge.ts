import { checkoutState } from '../git'
import { linesOf, readBounded } from '../git/read'
import { NET_LIMIT, abortOperation, isConflict, operation, run } from '../git_ops'
import { userAsked } from '../git_trust'
import { moveRefs } from '../worktree_create/move_refs'
import { findBranch } from '../worktrees'

/** A merge stopped on these files and was taken back. */
export class MergeConflicts extends Error {
  readonly kind = 'merge_conflicts'

  constructor(readonly data: { files: string[]; branch: string; into: string }) {
    super(`${data.branch} and ${data.into} change the same lines in ${data.files.join(', ')}`)
  }
}

export interface Merged {
  /** Puts the base back where it was, as long as nothing was added to it. */
  undo: () => Promise<void>
}

/** Merge `branch` into `into` where that is checked out. On a conflict nothing changes and `MergeConflicts` says where. */
export const mergeInto = (root: string, branch: string, into: string): Promise<Merged> =>
  userAsked(async () => {
    const place = await findBranch(root, into)
    const before = await commitOf(root, `refs/heads/${into}`)
    if (!before) throw new Error(`there is no local branch ${into}`)
    if (!place) return moveAhead(root, branch, into, before)
    try {
      await run(place.path, ['merge', '--no-edit', branch], { brief: true })
    } catch (e) {
      if (operation(place.path) !== 'merge') throw e
      const files = (await checkoutState(place.path)).changes.filter((c) => isConflict(c.code)).map((c) => c.path)
      await abortOperation(place.path, 'merge')
      throw new MergeConflicts({ files, branch, into })
    }
    const after = await commitOf(root, `refs/heads/${into}`)
    return {
      undo: () =>
        userAsked(async () => {
          if ((await commitOf(root, `refs/heads/${into}`)) !== after) throw new Error(`there are newer commits on ${into}`)
          // Files the user changed since stay; git refuses when it would have to touch one.
          await run(place.path, ['reset', '--keep', before], { brief: true })
        })
    }
  })

/** No folder has the base checked out: it can only move forward to the branch. */
async function moveAhead(root: string, branch: string, into: string, before: string): Promise<Merged> {
  const head = await commitOf(root, `refs/heads/${branch}`)
  const base = (await readBounded(root, ['merge-base', before, head ?? ''])).trim()
  if (!head || base !== before) throw new Error(`${into} has commits of its own and is checked out nowhere: open it in a folder first`)
  await moveRefs(root, `cosmo: merge ${branch}`, [`update refs/heads/${into} ${head} ${before}`])
  return { undo: () => userAsked(() => moveRefs(root, `cosmo: undo merge of ${branch}`, [`update refs/heads/${into} ${before} ${head}`])) }
}

const commitOf = async (root: string, ref: string): Promise<string | null> => linesOf(await readBounded(root, ['for-each-ref', '--format=%(objectname)', ref]))[0] ?? null

/**
 * Bring the base into the checkout's branch, fetched first when it is a remote's. True: done; false: it stopped on conflicts, which
 * wait to be solved there.
 */
export const bringIn = (top: string, base: string): Promise<boolean> =>
  userAsked(async () => {
    const remote = linesOf(await readBounded(top, ['remote'])).find((name) => base.startsWith(`${name}/`))
    if (remote) await run(top, ['fetch', '--quiet', '--end-of-options', remote, base.slice(remote.length + 1)], { limit: NET_LIMIT, brief: true })
    try {
      await run(top, ['merge', '--no-edit', base], { brief: true })
      return true
    } catch (e) {
      if (operation(top) === 'merge') return false
      throw e
    }
  })
