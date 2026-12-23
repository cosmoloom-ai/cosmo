import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { mayRun, readBounded, repository, type Repository } from '../git'
import { canonical } from '../util/paths'
import { commitOf, readText, usesReftable } from './ref_files'
import type { Status } from './status'

/** A checkout of a repository. */
export interface WorktreeInfo {
  path: string
  /** null: detached. */
  branch: string | null
  /** Its commit; empty before the first one. */
  head: string
  /** The repository's main checkout. */
  is_main: boolean
  locked: boolean
  /** Its folder is gone; `git worktree prune` would drop it. */
  prunable: boolean
  /** null until it is read (`withStatus`). */
  status: Status | null
}

/** Every worktree of the repository at `root`, the main checkout first; empty outside git. */
export async function list(root: string): Promise<WorktreeInfo[]> {
  const repo = repository(root)
  if (!repo) return []
  // There the files do not say which branches are checked out.
  if (usesReftable(repo.common_dir) && mayRun(root)) return parseList(await readBounded(root, ['worktree', 'list', '--porcelain']))
  const entries = path.join(repo.common_dir, 'worktrees')
  const names = await fsp.readdir(entries).catch(() => [])
  const linked = await Promise.all(names.map((name) => linkedAt(path.join(entries, name), repo.common_dir)))
  const head = await headOf(repo.common_dir, repo.common_dir)
  const main: WorktreeInfo = { path: mainFolder(repo), ...head, is_main: true, locked: false, prunable: false, status: null }
  return [main, ...linked.filter((w) => w !== null).sort((a, b) => (a.path < b.path ? -1 : 1))]
}

/** The main checkout's folder; of a bare repository, the repository. */
function mainFolder({ top, git_dir, common_dir }: Repository): string {
  if (git_dir === common_dir) return canonical(top)
  return path.basename(common_dir) === '.git' ? path.dirname(common_dir) : common_dir
}

/** The worktree of an entry in git's `worktrees` folder. */
async function linkedAt(entry: string, commonDir: string): Promise<WorktreeInfo | null> {
  const named = await readText(path.join(entry, 'gitdir'))
  if (!named) return null
  // The `.git` file of the checkout, absolute or relative to the entry.
  const dotGit = path.resolve(entry, named)
  return {
    path: path.dirname(dotGit),
    ...(await headOf(entry, commonDir)),
    is_main: false,
    locked: fs.existsSync(path.join(entry, 'locked')),
    prunable: !fs.existsSync(path.dirname(dotGit)),
    status: null
  }
}

async function headOf(gitDir: string, commonDir: string): Promise<Pick<WorktreeInfo, 'branch' | 'head'>> {
  const head = await readText(path.join(gitDir, 'HEAD'))
  const ref = /^ref:\s*(.+)$/.exec(head)?.[1]
  if (!ref) return { branch: null, head }
  const branch = ref.startsWith('refs/heads/') && ref !== 'refs/heads/.invalid' ? ref.slice('refs/heads/'.length) : null
  return { branch, head: (await commitOf(commonDir, ref)) ?? '' }
}

/** What `git worktree list --porcelain` prints. */
export function parseList(text: string): WorktreeInfo[] {
  const blocks = text.split(/\n\n+/).filter((block) => block.trim())
  return blocks.map((block, i) => {
    const said = new Map(block.trim().split('\n').map((line) => [line.split(' ', 1)[0]!, line.slice(line.indexOf(' ') + 1)]))
    return {
      path: path.normalize(said.get('worktree') ?? ''),
      branch: said.get('branch')?.replace(/^refs\/heads\//, '') ?? null,
      head: said.get('HEAD')?.replace(/^0+$/, '') ?? '',
      is_main: i === 0,
      locked: said.has('locked'),
      prunable: said.has('prunable'),
      status: null
    }
  })
}

/** The worktree that has `branch` checked out. */
export const findBranch = async (root: string, branch: string): Promise<WorktreeInfo | null> =>
  (await list(root)).find((w) => w.branch === branch && !w.prunable) ?? null
