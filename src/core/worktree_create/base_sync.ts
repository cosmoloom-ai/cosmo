import { distance } from '../commit_facts'
import { linesOf, readBounded, userAsked } from '../git'
import { reason } from '../util/paths'
import { findBranch } from '../worktrees'
import { moveRefs } from './move_refs'
import { remoteBranch } from './start_points'

/** The local base branch has commits its remote lacks. */
export interface Divergence {
  local: string
  /** `origin/main`. */
  remote: string
  local_oid: string
  remote_oid: string
  /** How many commits only the local branch has. */
  local_only: number
}

/** Whether Sync is offered for the base `origin/main`: the local branch has commits of its own, and is checked out nowhere. */
export async function baseDivergence(root: string, base: string): Promise<Divergence | null> {
  const named = await remoteBranch(root, base)
  if (!named) return null
  const [, branch] = named
  const refs = [`refs/heads/${branch}`, `refs/remotes/${base}`]
  const commits = new Map(linesOf(await readBounded(root, ['for-each-ref', '--format=%(refname) %(objectname)', ...refs])).map((line) => line.split(' ') as [string, string]))
  const [local_oid, remote_oid] = refs.map((ref) => commits.get(ref))
  if (!local_oid || !remote_oid) return null
  const { ahead } = await distance(root, remote_oid, local_oid)
  if (!ahead || (await findBranch(root, branch))) return null
  return { local: branch, remote: base, local_oid, remote_oid, local_only: ahead }
}

async function refuseCheckedOut(root: string, branch: string): Promise<void> {
  if (await findBranch(root, branch)) throw new Error(`${branch} is checked out in a worktree`)
}

/**
 * Move the local base to the remote's tip and keep its commits on a new backup branch, whose name is returned. Nothing happens when the
 * branch moved since, or is checked out.
 */
export const syncBase = (root: string, d: Divergence): Promise<string> =>
  userAsked(async () => {
    await refuseCheckedOut(root, d.local)
    const backup = await backupName(root, d.local)
    const commands = [`create refs/heads/${backup} ${d.local_oid}`, `update refs/heads/${d.local} ${d.remote_oid} ${d.local_oid}`]
    await moveRefs(root, `cosmo: sync ${d.local} to remote, local commits on ${backup}`, commands)
    return backup
  })

/** A free `<branch>-backup`, `<branch>-backup-2`…, in any case, as two that differ in it are one file on most disks. */
async function backupName(root: string, branch: string): Promise<string> {
  const names = linesOf(await readBounded(root, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'])).map((name) => name.toLowerCase())
  for (let n = 1; ; n++) {
    const name = `${branch}-backup${n === 1 ? '' : `-${n}`}`
    const lower = name.toLowerCase()
    if (!names.some((taken) => taken === lower || taken.startsWith(`${lower}/`))) return name
  }
}

/** Put the base back where it was, if nothing moved it since. The backup branch stays. */
export const undoSync = (root: string, d: Divergence): Promise<void> =>
  userAsked(async () => {
    await refuseCheckedOut(root, d.local)
    await moveRefs(root, `cosmo: undo sync of ${d.local}`, [`update refs/heads/${d.local} ${d.local_oid} ${d.remote_oid}`]).catch((e: unknown) => {
      throw new Error(`${d.local} moved since the sync: ${reason(e)}`, { cause: e })
    })
  })
