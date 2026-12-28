import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { branches } from '../git'
import { run } from '../git_ops'
import { dir as home } from '../home'
import { mapLimit } from '../util/async'
import { samePath } from '../util/paths'
import { deleteCheckout, deleteFolder, deleteIfMerged, inspectRemoval as inspectWorktree, type Removal } from '../worktrees/remove'
import { delist, MANIFEST, type MemberCheckout, read, TaskFolder } from './manifest'

/**
 * What deleting a task folder loses, as `member/path`: each member's uncommitted and ignored files, and files that are in no
 * repository. A member git could not look at makes the whole folder unchecked; one whose checkout is gone has nothing left to lose.
 */
export async function inspectRemoval(tf: TaskFolder): Promise<Removal> {
  const members = TaskFolder.gitMembers(tf).filter((m) => fs.lstatSync(m.checkout_path, { throwIfNoEntry: false }))
  const looks = await mapLimit(members, 4, (m) => inspectWorktree(m.checkout_path))
  const within = (paths: (look: Removal) => string[]): string[] => looks.flatMap((look, i) => paths(look).map((p) => `${members[i]!.relative_path}/${p}`))
  const unchecked = [
    ...tf.unverified.map((rel) => `${rel}: not a worktree Cosmo can check`),
    ...looks.flatMap((look, i) => (look.unchecked === null ? [] : [`${members[i]!.relative_path}: ${look.unchecked}`]))
  ]
  return { dirty: [...within((look) => look.dirty), ...(await looseEntries(tf))], ignored: within((look) => look.ignored), unchecked: unchecked[0] ?? null }
}

/** What someone put in the task folder beside the repositories: only this folder has it. */
async function looseEntries(tf: TaskFolder): Promise<string[]> {
  const members = new Set([...tf.members.map((m) => m.relative_path), ...tf.unverified])
  const parents = new Set([...members].flatMap((rel) => rel.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))
  const linked = new Set(tf.linked_root_entries)
  const isTheProjects = async (entry: fs.Dirent, rel: string): Promise<boolean> =>
    linked.has(rel) && (entry.isSymbolicLink() || (entry.isFile() && (await isSameFile(path.join(tf.project_root, rel), path.join(tf.task_root, rel)))))
  const loose: string[] = []
  const look = async (dir: string): Promise<void> => {
    for (const entry of await fsp.readdir(path.join(tf.task_root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name
      if (members.has(rel) || rel === MANIFEST || rel === '.cosmo' || (await isTheProjects(entry, rel))) continue
      if (parents.has(rel) && entry.isDirectory()) await look(rel)
      else loose.push(rel)
    }
  }
  await look('')
  return loose
}

/** Where files could not be linked, `copy` is another name of the project's file or a copy: nobody wrote into it since. */
async function isSameFile(file: string, copy: string): Promise<boolean> {
  const [one, other] = await Promise.all([file, copy].map((at) => fsp.stat(at, { bigint: true }).catch(() => null)))
  if (!one || !other || one.size !== other.size) return false
  if (one.ino === other.ino && one.dev === other.dev) return true
  const [text, copied] = await Promise.all([fsp.readFile(file), fsp.readFile(copy)])
  return text.equals(copied)
}

export interface Removed {
  /** Branches made for this folder that have commits merged nowhere, so git kept them. */
  branches_kept: string[]
}

/**
 * Delete a task folder the user confirmed: every worktree in it (`force` also drops what would be lost), the branches made for it when
 * they are merged, the links and the folder. Everything is checked before the first member goes; the project itself is not touched.
 */
export async function remove(taskRoot: string, force: boolean): Promise<Removed> {
  if (path.dirname(taskRoot) === taskRoot || samePath(home(), taskRoot)) throw new Error(`refusing to remove ${taskRoot}`)
  const tf = read(taskRoot)
  if (!tf) throw new Error(`${taskRoot} is not a task folder`)
  if (!force) {
    const { dirty, unchecked } = await inspectRemoval(tf)
    if (unchecked !== null) throw new Error(`could not check it for uncommitted changes (${unchecked})`)
    if (dirty.length) throw new Error('it has uncommitted changes')
  }
  const kept: string[] = []
  for (const member of TaskFolder.gitMembers(tf)) if (!(await removeMember(member, force))) kept.push(`${member.display_name}: ${member.branch}`)
  // Written since the look above: then the folder stays, still a task folder.
  if (!force && (await looseEntries(tf)).length) throw new Error('it has uncommitted changes')
  // First the links, so that nothing can reach the project through them.
  for (const name of tf.linked_root_entries) await removeLink(path.join(taskRoot, name))
  await deleteFolder(taskRoot)
  delist(tf.project_root, taskRoot)
  return { branches_kept: kept }
}

/** Delete a member's worktree, and its branch when it is merged; false when the branch was kept. */
async function removeMember({ source_path, checkout_path, branch, branch_created }: MemberCheckout, force: boolean): Promise<boolean> {
  if (fs.existsSync(checkout_path)) await deleteCheckout(source_path, checkout_path, force, true)
  await run(source_path, ['worktree', 'prune']).catch(() => {})
  if (!branch_created || branch === null || !(await branches(source_path)).includes(branch)) return true
  return deleteIfMerged(source_path, branch)
}

async function removeLink(link: string): Promise<void> {
  if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) await fsp.unlink(link)
}
