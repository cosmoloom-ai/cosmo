import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createWorktree, readBounded, userAsked } from '../git'
import { run } from '../git_ops'
import { now } from '../model'
import { Store } from '../store'
import { mapLimit } from '../util/async'
import { reason } from '../util/paths'
import { linkAndCopy, linkDir, worktreeConfig } from '../worktree_setup'
import { repoDir } from '../worktrees/create'
import { enlist, MANIFEST, type MemberCheckout, type TaskFolder, writeManifest } from './manifest'
import { inGitRepo, type Member, scanMembers } from './members'

export interface CreateRequest {
  project: string
  /** The folder worktrees go into. */
  base_dir: string
  branch: string
  /** Where the branch starts in every repository; empty: at its HEAD. */
  base_branch: string
  /** Where it starts in some of them, by member id. */
  member_bases: Map<string, string>
}

/** The folder name for a task. */
export const folderSegment = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '')

/** Make a task folder. What was made is taken back when something fails, or when `signal` stops it. */
export function create(req: CreateRequest, signal?: AbortSignal): Promise<TaskFolder> {
  return userAsked(async () => {
    if (inGitRepo(req.project)) throw new Error(`${req.project} is a Git checkout, not a multi-repo project folder`)
    const members = await scanMembers(req.project)
    if (!members.length) throw new Error(`no Git repositories in ${req.project}`)
    if (!safeRef(req.branch)) throw new Error('invalid branch name')
    const [taskRoot, branch] = await claimRoot(repoDir(req.base_dir, req.project), folderSegment(req.branch) || 'task', req.branch)
    const made: MemberCheckout[] = []
    try {
      await checkOutAll(req, members, taskRoot, branch, made, signal)
      await mapLimit(made, 4, (m) => linkAndCopy(m.source_path, m.checkout_path, worktreeConfig(new Store(m.source_path)), () => {}))
      const linked = await linkEntries(req.project, taskRoot, made)
      signal?.throwIfAborted()
      const tf: TaskFolder = {
        id: randomBytes(8).toString('hex'),
        project_root: req.project,
        task_root: taskRoot,
        branch_name: branch,
        members: made,
        linked_root_entries: linked,
        created_at: now(),
        unverified: []
      }
      writeManifest(tf)
      enlist(req.project, taskRoot)
      return tf
    } catch (e) {
      await takeBack(made, taskRoot)
      throw e
    }
  })
}

export const safeRef = (ref: string): boolean => ref !== '' && !ref.startsWith('-') && !ref.includes('\0')

/** Make a new folder in `dir`: `segment`, else `segment-2`…; the branch gets the same suffix. */
async function claimRoot(dir: string, segment: string, branch: string): Promise<[folder: string, branch: string]> {
  await fsp.mkdir(dir, { recursive: true })
  for (let n = 1; n < 10_000; n++) {
    const suffix = n === 1 ? '' : `-${n}`
    const folder = path.join(dir, segment + suffix)
    try {
      await fsp.mkdir(folder)
      return [folder, branch + suffix]
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(`create ${folder}: ${reason(e)}`, { cause: e })
    }
  }
  throw new Error(`no free task folder name for ${segment}`)
}

/** Check out every member, a few at once, and add them to `made` in their order. Ends only when none is at work any more. */
async function checkOutAll(req: CreateRequest, members: Member[], taskRoot: string, branch: string, made: MemberCheckout[], signal?: AbortSignal): Promise<void> {
  const errors: unknown[] = []
  const done = await mapLimit(members, 4, async (member) => {
    if (errors.length) return null
    try {
      signal?.throwIfAborted()
      return await checkOut(req, member, taskRoot, branch)
    } catch (e) {
      errors.push(e)
      return null
    }
  })
  made.push(...done.filter((m) => m !== null))
  if (errors.length) throw errors[0]
}

async function checkOut(req: CreateRequest, { id, source }: Member, taskRoot: string, branch: string): Promise<MemberCheckout> {
  const exists = await isCommit(source, `refs/heads/${branch}`)
  const base = exists ? null : await memberBase(source, id, req.base_branch, req.member_bases.get(id) ?? '')
  const checkout = path.join(taskRoot, ...id.split('/'))
  await fsp.mkdir(path.dirname(checkout), { recursive: true })
  await createWorktree(source, checkout, branch, base).catch((e: unknown) => {
    throw new Error(`${id}: ${reason(e)}`, { cause: e })
  })
  return {
    member_id: id,
    display_name: path.basename(source),
    kind: 'git',
    source_path: source,
    checkout_path: checkout,
    relative_path: id,
    branch,
    branch_created: !exists
  }
}

const isCommit = (repo: string, rev: string): Promise<boolean> =>
  readBounded(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]).then(() => true, () => false)

/**
 * Where a member's branch starts; null for its HEAD. Its own base must exist (a typo fails instead of starting elsewhere); the base for
 * all is taken where there is one, the remote's before the local one.
 */
export async function memberBase(repo: string, name: string, forAll: string, own: string): Promise<string | null> {
  const wanted = own.trim() || forAll.trim()
  const places = wanted.includes('/') ? [wanted, `origin/${wanted}`] : [`origin/${wanted}`, wanted]
  if (safeRef(wanted)) for (const ref of places) if (await isCommit(repo, ref)) return ref
  if (own.trim()) throw new Error(`base branch ${own.trim()} not found in ${name}`)
  return null
}

/** Link the project's other top-level entries; returns the names of those that could be linked. */
async function linkEntries(project: string, taskRoot: string, members: MemberCheckout[]): Promise<string[]> {
  const taken = new Set(['.git', MANIFEST, '.cosmo', ...members.map((m) => m.relative_path.split('/')[0]!)].map((name) => name.toLowerCase()))
  const linked: string[] = []
  for (const name of (await fsp.readdir(project)).sort()) {
    if (taken.has(name.toLowerCase())) continue
    const [from, to] = [path.join(project, name), path.join(taskRoot, name)]
    try {
      const stat = fs.statSync(from)
      await (stat.isDirectory() ? linkDir(from, to) : linkFile(from, to, stat.size))
      linked.push(name)
    } catch {
      // A broken link, or a large file where there can be none: the task folder goes without it.
    }
  }
  return linked
}

/** Larger files than what tells agents about a project are not copied. */
const COPIED_MAX = 8 * 1024 * 1024

/** Windows links files only for administrators and developers. There the file gets a second name, and on another drive a copy. */
async function linkFile(from: string, to: string, size: number): Promise<void> {
  await fsp.symlink(from, to, 'file').catch(() => fsp.link(from, to)).catch((e: unknown) => {
    if (size > COPIED_MAX) throw e
    return fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL)
  })
}

/** Undo a creation that failed: only what it made. */
async function takeBack(made: MemberCheckout[], taskRoot: string): Promise<void> {
  const quietly = (source: string, ...args: string[]): Promise<unknown> => run(source, args).catch(() => {})
  for (const { source_path, checkout_path, branch, branch_created } of made) {
    await quietly(source_path, 'worktree', 'remove', '--force', checkout_path)
    if (branch_created) await quietly(source_path, 'branch', '-D', '--', branch!)
  }
  await fsp.rm(taskRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  for (const { source_path } of made) await quietly(source_path, 'worktree', 'prune')
}
