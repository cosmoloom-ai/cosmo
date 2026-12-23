import { checkoutState, type FileChange, readBounded, userAsked } from '../git'
import { publish, push } from '../source_control'
import { reason } from '../util/paths'
import type { WorktreeInfo } from '../worktrees/list'
import type { Status } from '../worktrees/status'
import { safeRef } from './create'
import { list, type MemberCheckout, TaskFolder, trusted } from './manifest'

/** A repository's part of the task folder's Source Control. */
export interface MemberStatus {
  member: MemberCheckout
  branch: string | null
  changes: FileChange[]
  ahead: number
  behind: number
  has_upstream: boolean
  /** Why git could not tell. */
  error: string | null
}

/** The status of every member; empty in a project the user has not trusted. */
export async function status(tf: TaskFolder): Promise<MemberStatus[]> {
  return trusted(tf) ? Promise.all(TaskFolder.gitMembers(tf).map((m) => memberStatus(m, 'all'))) : []
}

async function memberStatus(member: MemberCheckout, untracked: 'all' | 'normal'): Promise<MemberStatus> {
  try {
    const { branch, changes, ahead, behind } = await checkoutState(member.checkout_path, { untracked })
    return { member, branch, changes, ahead: ahead ?? 0, behind: behind ?? 0, has_upstream: ahead !== null, error: null }
  } catch (e) {
    return { member, branch: null, changes: [], ahead: 0, behind: 0, has_upstream: false, error: reason(e) }
  }
}

/** Push one member's branch; the first time to the remote the user set for pushing, else `origin`. */
export const pushMember = (m: Pick<MemberCheckout, 'checkout_path'>): Promise<void> =>
  userAsked(async () => {
    const { branch, ahead } = await checkoutState(m.checkout_path, { untracked: 'normal' })
    if (branch === null) throw new Error('cannot push a detached HEAD')
    if (ahead !== null) return push(m.checkout_path)
    const setting = (name: string): Promise<string> => readBounded(m.checkout_path, ['config', name]).then((value) => value.trim(), () => '')
    const remote = (await setting(`branch.${branch}.pushRemote`)) || (await setting('remote.pushDefault')) || 'origin'
    if (!safeRef(remote)) throw new Error('invalid remote')
    await publish(m.checkout_path, remote, branch)
  })

/** The project and its task folders, listed as worktrees. */
export async function asWorktrees(project: string): Promise<WorktreeInfo[]> {
  const row = (at: string, branch: string | null, state: Status | null): WorktreeInfo =>
    ({ path: at, branch, head: '', is_main: branch === null, locked: false, prunable: false, status: state })
  const folders = await Promise.all(list(project).map(async (tf) => row(tf.task_root, tf.branch_name, trusted(tf) ? await totals(tf) : null)))
  return [row(project, null, null), ...folders]
}

async function totals(tf: TaskFolder): Promise<Status> {
  const states = await Promise.all(TaskFolder.gitMembers(tf).map((m) => memberStatus(m, 'normal')))
  const sum = (count: (s: MemberStatus) => number): number => states.reduce((all, s) => all + count(s), 0)
  return { ahead: sum((s) => s.ahead), behind: sum((s) => s.behind), dirty: sum((s) => s.changes.length), base: '' }
}
