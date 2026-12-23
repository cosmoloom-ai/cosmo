import { checkoutState, isCosmoState, userAsked } from '../git'
import { forcePushWithLease, inIndex, isConflict, NET_LIMIT, run, stageAll } from '../git_ops'
import { RunError } from '../process'
import { summarizeCommitFailure } from '../sc_ai'
import type { Kind, Prepare } from './ladder'
import type { BranchState } from './state'

/** A commit that git or a hook refused: one line about it, and all that was printed (for Fix with AI). */
export class CommitFailure extends Error {
  constructor(
    readonly summary: string,
    readonly output: string
  ) {
    super(summary)
  }
}

export async function commit(cwd: string, args: string[]): Promise<void> {
  try {
    await run(cwd, ['commit', ...args])
  } catch (e) {
    const { cause } = e as Error
    if (cause instanceof RunError && cause.kind === 'failed') throw new CommitFailure(summarizeCommitFailure(cause.message), cause.message)
    throw e
  }
}

function needed(message: string): string {
  if (!message.trim()) throw new Error('enter a commit message')
  return message.trim()
}

/** Commit what is staged; with nothing staged, stage every change but Cosmo's own first. */
export const commitAll = (cwd: string, message: string): Promise<void> =>
  userAsked(async () => {
    const text = needed(message)
    const changes = (await checkoutState(cwd)).changes.filter((c) => !isCosmoState(c.path))
    if (!changes.some(inIndex)) {
      // Staging them would commit the conflict markers.
      if (changes.some((c) => isConflict(c.code))) throw new Error('resolve the conflicts first')
      await stageAll(cwd)
    }
    await commit(cwd, ['-m', text])
  })

/** Commit only what is staged. */
export const commitStaged = (cwd: string, message: string): Promise<void> => userAsked(async () => commit(cwd, ['-m', needed(message)]))

/** Fold what is staged into the last commit; an empty message keeps the old one. The caller asks first when it is already pushed. */
export const amend = (cwd: string, message: string): Promise<void> =>
  userAsked(() => commit(cwd, ['--amend', ...(message.trim() ? ['-m', message.trim()] : ['--no-edit'])]))

const network = (cwd: string, args: string[], signal?: AbortSignal): Promise<void> => userAsked(async () => void (await run(cwd, args, { limit: NET_LIMIT, brief: true, signal })))

/** First push of a branch; it then follows the remote branch. */
export const publish = (cwd: string, remote: string, branch: string, signal?: AbortSignal): Promise<void> =>
  network(cwd, ['push', '--set-upstream', '--end-of-options', remote, `refs/heads/${branch}:refs/heads/${branch}`], signal)

/** Push to the upstream. Git refuses one with another name (`push.default=simple`) rather than push elsewhere. */
export const push = (cwd: string, signal?: AbortSignal): Promise<void> => network(cwd, ['push'], signal)

/** Pull with the user's own settings. */
export const pull = (cwd: string): Promise<void> => network(cwd, ['pull', '--no-edit'])

export const fetch = (cwd: string, signal?: AbortSignal): Promise<void> => network(cwd, ['fetch', '--prune'], signal)

/** Run the panel's main action; `message` is for `commit`. `create_pr` opens the composer, so there is nothing to run. */
export const runAction = (cwd: string, s: BranchState, kind: Kind, message: string): Promise<void> =>
  userAsked(async () => {
    if (kind === 'stage') await stageAll(cwd)
    else if (kind === 'commit') await commitStaged(cwd, message)
    else if (kind === 'publish') await publishBranch(cwd, s)
    else if (kind === 'force_push') await forcePushWithLease(cwd)
    if (kind === 'pull' || kind === 'sync') await pull(cwd)
    if (kind === 'push' || kind === 'sync') await push(cwd)
  })

async function publishBranch(cwd: string, { remote, branch }: BranchState): Promise<void> {
  if (remote === null || branch === null) throw new Error('no branch or remote to publish to')
  await publish(cwd, remote, branch)
}

/** Run the steps `createPrIntent` chose. */
export const prepare = (cwd: string, s: BranchState, steps: Prepare, message: string): Promise<void> =>
  userAsked(async () => {
    if (steps.commit) await commitAll(cwd, message)
    if (steps.publish) await publishBranch(cwd, s)
    if (steps.push) await push(cwd)
  })
