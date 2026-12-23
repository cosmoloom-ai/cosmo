import fsp from 'node:fs/promises'
import path from 'node:path'
import { distance } from '../commit_facts'
import { checkoutState, isCosmoState, mayRun, repository, type Repository } from '../git'
import { asWorktrees, isMultiRepo } from '../task_folders'
import { inside } from '../util/paths'
import { list, type WorktreeInfo } from './list'
import { commitOf } from './ref_files'

/** Commits ahead of and behind the base, and uncommitted files. */
export interface Status {
  ahead: number
  behind: number
  /** An untracked folder counts once; Cosmo's own files do not count. */
  dirty: number
  /** What ahead and behind count against: the upstream, else the main checkout's branch. */
  base: string
}

/** What a worktree without an upstream is compared with. */
export interface Base {
  name: string
  commit: string | null
}

/** The main checkout's branch; when it is detached, `main`. */
export async function baseOf(repo: Repository, main: WorktreeInfo): Promise<Base> {
  if (main.branch !== null) return { name: main.branch, commit: main.head || null }
  return { name: 'main', commit: await commitOf(repo.common_dir, 'refs/heads/main') }
}

/** A status as last read. */
interface Known {
  status: Status
  /** What it depends on, as it was just before. */
  stamp: string
  upstream: string | null
  upstream_commit: string | null
  at: number
  /** Work went on there then. */
  busy: boolean
}

/** How long a status is shown without looking again: the safety net for a change nothing here sees. */
export const KEPT_FOR = 60_000

/**
 * Reads the statuses of a repository's worktrees again and again. One `git status` tells all about a worktree, but it looks at every
 * file, so it runs only where something may have changed: where work goes on (or did the last time: its last edits), where the index,
 * the commit or the upstream moved, in the main checkout (its watcher sees edits and asks for the pass), or after a minute.
 */
export class StatusReader {
  private known = new Map<string, Known>()

  /** The worktrees with their statuses; `busy` are the folders where agents and terminals run. */
  async read(root: string, busy: readonly string[] = []): Promise<WorktreeInfo[]> {
    const repo = repository(root)
    // The workspaces of a project of several repositories are its task folders.
    if (!repo) return (await isMultiRepo(root)) ? asWorktrees(root) : []
    const items = await list(root)
    // Where git may not run by itself, the worktrees show without statuses.
    const present = mayRun(root) ? items.filter((w) => !w.prunable) : []
    const paths = new Set(present.map((w) => w.path))
    for (const at of this.known.keys()) if (!paths.has(at)) this.known.delete(at)

    const base = await baseOf(repo, items[0]!)
    const read = present.map(async (w) => {
      w.status = await this.statusOf(w, repo, base, busy.some((dir) => inside(dir, w.path)))
    })
    await Promise.all(read)
    return items
  }

  private async statusOf(w: WorktreeInfo, repo: Repository, base: Base, busy: boolean): Promise<Status | null> {
    const stamp = await stampOf(w, repo, base)
    const known = this.known.get(w.path)
    if (known && !w.is_main && !busy && (await stillTrue(known, stamp, repo))) return known.status
    try {
      const at = performance.now()
      const state = await checkoutState(w.path, { untracked: 'normal' })
      const dirty = state.changes.filter((c) => !isCosmoState(c.path)).length
      // Without counts, the upstream it once had is gone.
      const { upstream, ahead, behind } = state
      const status: Status =
        upstream !== null && ahead !== null && behind !== null
          ? { ahead, behind, dirty, base: upstream }
          : { ...(await distanceFrom(base, w.path, state.head)), dirty, base: base.name }
      this.known.set(w.path, { status, stamp, upstream, upstream_commit: await commitOfUpstream(repo, upstream), at, busy })
      return status
    } catch {
      // Not known is not "no changes".
      this.known.delete(w.path)
      return null
    }
  }
}

async function stillTrue(known: Known, stamp: string, repo: Repository): Promise<boolean> {
  if (known.busy || known.stamp !== stamp || performance.now() - known.at >= KEPT_FOR) return false
  return (await commitOfUpstream(repo, known.upstream)) === known.upstream_commit
}

const distanceFrom = async (base: Base, dir: string, head: string | null): Promise<{ ahead: number; behind: number }> =>
  base.commit && head ? distance(dir, base.commit, head) : { ahead: 0, behind: 0 }

const commitOfUpstream = async (repo: Repository, upstream: string | null): Promise<string | null> => upstream && commitOf(repo.common_dir, `refs/remotes/${upstream}`)

const changed = (file: string): Promise<string> => fsp.stat(file).then((s) => `${s.mtimeMs} ${s.size}`, () => '-')

/** What moves when a worktree's changes are staged or committed, its branch is switched, its upstream set, or the base moves. */
async function stampOf(w: WorktreeInfo, { common_dir }: Repository, base: Base): Promise<string> {
  const gitDir = repository(w.path)?.git_dir ?? w.path
  const files = [path.join(gitDir, 'index'), path.join(common_dir, 'config'), path.join(common_dir, 'reftable', 'tables.list')]
  return [w.branch, w.head, base.name, base.commit, ...(await Promise.all(files.map(changed)))].join('\n')
}

/** `list` with every status read now. */
export const withStatus = (root: string): Promise<WorktreeInfo[]> => new StatusReader().read(root)
