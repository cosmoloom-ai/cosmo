import fsp from 'node:fs/promises'
import path from 'node:path'
import { createWorktree, refs, userAsked } from '../git'
import { run } from '../git_ops'
import { Store } from '../store'
import * as taskFolders from '../task_folders'
import * as workItems from '../work_items'
import { linkAndCopy, type WorktreeConfig } from '../worktree_setup'
import { key, Meta, now, type Origin, update } from '../worktree_meta'
import { findBranch, freePathFor, list, projectIn } from '../worktrees'
import { fireWorktree } from '../worktrees/hooks'
import { branchFromName, expandShortcodes, generatedName } from './names'
import { fetchPr } from './pull_requests'
import { fetchStart, hasBranch } from './start_points'

/** An issue a worktree is for, with the name offered for it and the branch its tracker suggests. */
export interface IssueSource {
  name: string
  branch: string
  url: string
}

/** What to create. */
export interface CreateRequest {
  /** The repository's main checkout, or the folder of a project of several repositories. */
  root: string
  /** The folder worktrees go into. */
  base: string
  /** As typed, with emoji or not; empty: a generated one. */
  name: string
  /** Start point; empty: HEAD. */
  from: string
  /** Create it from this pull request instead. */
  pr: number | null
  /** The issue it is for: while the name is still the issue's, its branch and link are used. */
  issue: IssueSource | null
  /** The parent workspace, for nesting in the sidebar. */
  parent: string | null
  /** The status it starts with (a lane of the board). */
  status?: string | null
  origin: Origin
  cfg: WorktreeConfig
}

/** What the job that shows a creation is told of it. */
export interface Progress {
  step(name: 'fetch' | 'checkout' | 'copy'): void
  /** Take the branch; throws when another job is making a worktree for it. */
  branch(name: string): void
  /** Branches other jobs are making worktrees for. */
  taken(): string[]
}

interface Naming {
  branch: string
  /** What the user typed, when the branch does not say it. */
  name: string | null
  generated: boolean
  /** Fetching the pull request made the branch. */
  made: boolean
}

/** The worktree of a request; `isNew`: made for it, not one its branch had already. */
export interface Made {
  folder: string
  isNew: boolean
}

/** Create the worktree. When it fails, or `signal` stops it, what it made is taken back, and nothing else. */
export const make = (req: CreateRequest, signal: AbortSignal, progress: Progress): Promise<Made> =>
  userAsked(async () => {
    const undo: (() => Promise<unknown>)[] = []
    try {
      const naming = await nameIt(req, signal, progress)
      if (naming.made) undo.push(() => run(req.root, ['branch', '-D', '--', naming.branch]))
      signal.throwIfAborted()
      if (await taskFolders.isMultiRepo(req.root)) return await makeTaskFolder(req, naming, signal, progress)
      return await makeWorktree(req, naming, signal, progress, undo)
    } catch (e) {
      for (const step of undo.reverse()) await step().catch(() => {})
      throw e
    }
  })

async function nameIt(req: CreateRequest, signal: AbortSignal, progress: Progress): Promise<Naming> {
  if (req.pr !== null) {
    progress.step('fetch')
    const { branch, title, created } = await fetchPr(req.root, req.pr, signal)
    progress.branch(branch)
    return { branch, name: `#${req.pr} ${title}`, generated: false, made: created }
  }
  const typed = expandShortcodes(req.name.trim())
  const used = typed ? [] : await usedNames(req.root)
  const name = typed || generatedName([...used, ...progress.taken()])
  const branch = isForIssue(req) ? issueBranch(req.issue.branch) : branchFromName(name)
  progress.branch(branch)
  return { branch, name: typed && typed !== branch ? typed : null, generated: !typed, made: false }
}

/** Branches, and the folders of worktrees. */
async function usedNames(root: string): Promise<string[]> {
  if (await taskFolders.isMultiRepo(root)) return taskFolders.list(root).map((tf) => path.basename(tf.task_root))
  const [{ branches }, worktrees] = await Promise.all([refs(root), list(root)])
  return [...branches.map((branch) => branch.name), ...worktrees.map((w) => path.basename(w.path))]
}

const isForIssue = (req: CreateRequest): req is CreateRequest & { issue: IssueSource } => req.issue !== null && req.issue.name.trim() === req.name.trim()

/** The branch a tracker suggests, when git takes it as a name. */
const issueBranch = (branch: string): string =>
  branch && !/^[-/]|[/.]$|\.\.|\/\/|@\{|[\s~^:?*[\\\p{Cc}]/u.test(branch) ? branch : branchFromName(branch)

async function makeWorktree(req: CreateRequest, naming: Naming, signal: AbortSignal, progress: Progress, undo: (() => Promise<unknown>)[]): Promise<Made> {
  const { root, pr } = req
  const { branch } = naming
  if (pr === null && req.from) {
    progress.step('fetch')
    await fetchStart(root, req.from, signal)
  }
  signal.throwIfAborted()
  progress.step('checkout')
  const existing = await findBranch(root, branch)
  const isNew = !(await hasBranch(root, branch))
  const folder = existing?.path ?? (await freePathFor(req.base, root, branch))
  await fsp.mkdir(path.dirname(folder), { recursive: true })
  // It may also be there since a moment ago, made by the `cosmo` command: that one is not this job's to take back.
  const made = !existing && (await createWorktree(root, folder, branch, pr === null && req.from ? req.from : null))
  if (!made) {
    record(req, folder, naming, false)
    return { folder, isNew: false }
  }
  if (isNew) undo.push(() => run(root, ['branch', '-D', '--', branch]))
  undo.push(async () => {
    await run(root, ['worktree', 'remove', '--force', folder])
    await run(root, ['worktree', 'prune'])
  })
  signal.throwIfAborted()
  progress.step('copy')
  await linkAndCopy(root, projectIn(root, folder), req.cfg, () => {})
  signal.throwIfAborted()
  record(req, folder, naming, true)
  fireWorktree(root, 'worktree.created', folder, branch)
  return { folder, isNew: true }
}

async function makeTaskFolder(req: CreateRequest, naming: Naming, signal: AbortSignal, progress: Progress): Promise<Made> {
  progress.step('checkout')
  const wanted = { project: req.root, base_dir: req.base, branch: naming.branch, base_branch: req.from, member_bases: new Map() }
  const { task_root, branch_name } = await taskFolders.create(wanted, signal)
  record(req, task_root, { ...naming, branch: branch_name }, true)
  return { folder: task_root, isNew: true }
}

/** Write down what Cosmo keeps of a workspace; one that was there keeps what is known of it. */
function record(req: CreateRequest, folder: string, naming: Naming, created: boolean): void {
  const store = new Store(req.root)
  store.ensure()
  update(store, folder, (meta) => {
    // An earlier worktree at the same place may have left its own.
    if (created) Object.assign(meta, Meta.from(undefined), { generated: naming.generated, origin: req.pr === null ? req.origin : 'pr' })
    if (created) Object.assign(meta, { parent: req.parent === null ? null : key(req.parent), status: req.status ?? null })
    if (req.pr !== null) meta.pr = req.pr
    meta.name ??= naming.name
    meta.shown = true
    meta.focused_at = now()
  })
  if (isForIssue(req)) workItems.add(store, folder, [req.issue.url])
}
