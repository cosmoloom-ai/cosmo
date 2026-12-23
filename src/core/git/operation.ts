import fs from 'node:fs'
import path from 'node:path'
import { userAsked } from '../git_trust'
import { repository } from './places'
import { run } from './write'

/** A merge, rebase, cherry-pick or revert that stopped (a conflict) and waits to go on. */
export type Operation = 'merge' | 'rebase' | 'cherry_pick' | 'revert'

export const Operation = {
  /** The git command. */
  label: (op: Operation): string => op.replace('_', '-'),
  /** The key of its name in the locales. */
  key: (op: Operation): string => `sc.op_${op}`,
  continueCommand: (op: Operation): string => `git ${Operation.label(op)} --continue`,
  /** Only a rebase and a cherry-pick can leave the present commit out. */
  skipCommand: (op: Operation): string | null => (op === 'rebase' || op === 'cherry_pick' ? `git ${Operation.label(op)} --skip` : null)
}

/** The operation that waits in the checkout `cwd` is in, told by the files git keeps for it. */
export function operation(cwd: string): Operation | null {
  const repo = repository(cwd)
  if (!repo) return null
  const has = (name: string): boolean => fs.existsSync(path.join(repo.git_dir, name))
  if (has('MERGE_HEAD')) return 'merge'
  if (has('rebase-merge')) return 'rebase'
  // `applying`: a `git am`, which is none of these.
  if (has('rebase-apply')) return has('rebase-apply/applying') ? null : 'rebase'
  if (has('CHERRY_PICK_HEAD')) return 'cherry_pick'
  return has('REVERT_HEAD') ? 'revert' : null
}

/** Go on; a merge is committed with the message git prepared. */
export const continueOperation = (cwd: string, op: Operation): Promise<string> =>
  userAsked(() => run(cwd, op === 'merge' ? ['commit', '--no-edit', '--cleanup=strip'] : [Operation.label(op), '--continue']))

export const abortOperation = (cwd: string, op: Operation): Promise<string> => userAsked(() => run(cwd, [Operation.label(op), '--abort']))
