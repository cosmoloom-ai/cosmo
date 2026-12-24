import fs from 'node:fs'
import path from 'node:path'
import { ancestors } from '../util/paths'
import { readBounded } from './read'

/** Where a checkout keeps its git data, read from files: no git process. */
export interface Repository {
  /** The checkout's top folder. */
  top: string
  /** Its git directory; a linked worktree has its own. */
  git_dir: string
  /** The one its worktrees share: branches, objects, config. */
  common_dir: string
}

/** The checkout `dir` is in; null outside git. */
export function repository(dir: string): Repository | null {
  for (const top of ancestors(path.resolve(dir))) {
    const gitDir = gitDirOf(path.join(top, '.git'))
    if (gitDir) return { top, git_dir: gitDir, common_dir: commonDir(gitDir) }
  }
  return null
}

/** Would a worktree have `dir` in it? Not one that the repository around it does not know, such as a project in a home folder kept in git. */
export async function isInRepository(dir: string): Promise<boolean> {
  const top = repository(dir)?.top
  if (top === undefined) return false
  const inner = path.relative(top, path.resolve(dir)).replaceAll('\\', '/')
  return !inner || readBounded(dir, ['rev-parse', '--verify', '--quiet', `HEAD:${inner}`]).then(() => true, () => false)
}

function gitDirOf(dotGit: string): string | null {
  try {
    if (fs.statSync(dotGit).isDirectory()) return dotGit
    // A linked worktree or a submodule.
    const named = /^gitdir:(.*)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim()
    return named ? path.resolve(path.dirname(dotGit), named) : null
  } catch {
    return null
  }
}

function commonDir(gitDir: string): string {
  try {
    return path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim())
  } catch {
    return gitDir
  }
}

/** The commit checked out in `dir`; null outside git and before the first one. */
export const headCommit = (dir: string): Promise<string | null> =>
  readBounded(dir, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).then((out) => out.trim() || null, () => null)

/** The branch checked out in `dir`: `HEAD` when it is detached, null outside git. Also right before the first commit. */
export async function currentBranch(dir: string): Promise<string | null> {
  const repo = repository(dir)
  if (!repo) return null
  const head = await fs.promises.readFile(path.join(repo.git_dir, 'HEAD'), 'utf8').catch(() => '')
  const branch = /^ref:\s*refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim()
  // Repositories with another store for their refs put a placeholder there.
  if (branch && branch !== '.invalid') return branch
  if (/^[0-9a-f]{40,}\s*$/.test(head)) return 'HEAD'
  return (await readBounded(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim() || null
}
