import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { covers, trustedIn } from './config/workspace_trust'
import { ancestors, canonical, inside } from './util/paths'

/**
 * Where git may run. A repository's own config can name programs git starts even on a read, so Cosmo starts git (and `gh`,
 * which runs it) by itself only in a workspace the user trusted; elsewhere only for what the user asked for.
 */
export class NotTrusted extends Error {
  readonly kind = 'not_trusted'

  constructor(readonly dir: string) {
    super(`git was not run: ${dir} is in a workspace you have not trusted`)
    this.name = 'NotTrusted'
  }
}

/** Git information is missing because the workspace is not trusted, not because something went wrong. */
export const isNotTrusted = (e: unknown): boolean => e instanceof NotTrusted

/** One thing the user asked for; `over` once it is done, so work it left behind cannot go on using the permission. */
interface Request {
  over: boolean
}

const request = new AsyncLocalStorage<Request | null>()

/** Run `f` as something the user asked for (a commit, a worktree they confirmed). Never for what Cosmo reads by itself. */
export function userAsked<T>(f: () => T): T {
  const mine: Request = { over: false }
  const end = (): void => void (mine.over = true)
  let result: T
  try {
    result = request.run(mine, f)
  } catch (e) {
    end()
    throw e
  }
  if (result instanceof Promise) result.then(end, end)
  else end()
  return result
}

/** Whether this runs inside `userAsked`. */
export function asking(): boolean {
  const mine = request.getStore()
  return !!mine && !mine.over
}

/** `f` inside `userAsked` when `asked` (what `asking` said when work for later was asked for), outside it when not. */
export const askedIf = <T>(asked: boolean, f: () => T): T => (asked ? userAsked(f) : request.run(null, f))

/**
 * May Cosmo start git in `dir` by itself? Only in a workspace the user trusted: its folder and below, the repository it is
 * in with the linked worktrees, or a task folder of a trusted project. Reads files only.
 */
export function mayRead(dir: string): boolean {
  const places = repositoryPlaces(dir)
  return covers(dir, places) || places.some(isOfTrusted) || inTrustedTaskFolder(dir)
}

/** Is a trusted folder in this very repository, not in one of its own below? Git reads the same config in both. */
const isOfTrusted = (repository: string): boolean => trustedIn(repository).some((folder) => repositoryPlaces(folder).some((place) => canonical(place) === canonical(repository)))

export const mayRun = (dir: string): boolean => asking() || mayRead(dir)

/** The repository around `folder`: the nearest folder with a `.git`, and the main repository of a linked worktree. */
export function repositoryPlaces(folder: string): string[] {
  for (const top of ancestors(folder)) {
    const dotGit = path.join(top, '.git')
    if (!fs.existsSync(dotGit)) continue
    const main = mainRepository(dotGit)
    return main && canonical(main) !== canonical(top) ? [top, main] : [top]
  }
  return []
}

/**
 * The main repository of the linked worktree whose `.git` file this is. Anyone can write such a file naming some other
 * repository, so it counts only when the link is real both ways, as `git worktree add` leaves it; otherwise a folder could
 * borrow a trusted repository's trust.
 */
export function mainRepository(dotGit: string): string | null {
  try {
    if (!fs.lstatSync(dotGit).isFile()) return null
    const named = /^gitdir:(.*)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim()
    if (!named) return null
    const gitdir = fs.realpathSync.native(path.resolve(path.dirname(dotGit), named))
    const common = fs.realpathSync.native(path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()))
    if (path.basename(common) !== '.git' || !inside(gitdir, path.join(common, 'worktrees'))) return null
    // Written absolute, or relative to the gitdir (`worktree.useRelativePaths`).
    const back = fs.realpathSync.native(path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'gitdir'), 'utf8').trim()))
    return back === fs.realpathSync.native(dotGit) ? path.dirname(common) : null
  } catch {
    return null
  }
}

/**
 * A task folder names its project in a manifest, and the project's trust covers it. A manifest can come with a cloned
 * folder, so the project must list that folder too.
 */
function inTrustedTaskFolder(dir: string): boolean {
  for (const at of ancestors(dir)) {
    const manifest = path.join(at, '.cosmo-task-folder.json')
    try {
      if (!fs.lstatSync(manifest).isFile()) continue
      const project = (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { projectRoot?: unknown }).projectRoot
      if (typeof project !== 'string' || !covers(project, [])) return false
      const listed: unknown = JSON.parse(fs.readFileSync(path.join(project, '.cosmo', 'task_folders.json'), 'utf8'))
      return Array.isArray(listed) && listed.some((folder) => typeof folder === 'string' && canonical(folder) === canonical(at))
    } catch {
      // Not a task folder.
    }
  }
  return false
}
