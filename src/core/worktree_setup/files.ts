import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { LOCAL_LIMIT } from '../git_ops'
import { capture } from '../process'
import { logWarn } from '../store'
import { canonical, inside, reason } from '../util/paths'
import type { WorktreeConfig } from './config'
import { bringDependencies } from './dependencies'
import { normalizeRel, unique } from './repo_files'

const WINDOWS = process.platform === 'win32'

/** Those of `paths` git ignores in `root`. */
async function ignored(root: string, paths: string[]): Promise<Set<string>> {
  if (!paths.length) return new Set()
  const input = paths.map((p) => `${p}\0`).join('')
  // It exits with 1 when none is.
  const { stdout } = await capture('git', ['-c', 'core.fsmonitor=false', 'check-ignore', '-z', '--stdin'], { cwd: root, input, limit: LOCAL_LIMIT })
  return new Set(stdout.split('\0').filter(Boolean))
}

/** Something, even a broken link, already sits there. */
const occupied = (file: string): boolean => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined

/** Whether what is written at `rel` stays in `worktree`: a folder on the way may be a link the repository brought. */
function staysInside(worktree: string, rel: string): boolean {
  let parent = path.dirname(path.join(worktree, rel))
  while (!fs.existsSync(parent)) parent = path.dirname(parent)
  return inside(canonical(parent), worktree)
}

/** Make `to` point at the folder `from`. On Windows a junction, which needs no rights. */
export async function linkDir(from: string, to: string): Promise<void> {
  await fsp.symlink(from, to, WINDOWS ? 'junction' : 'dir').catch((e: unknown) => {
    // A network folder takes no junction.
    if (WINDOWS) return fsp.symlink(from, to, 'dir')
    throw e
  })
}

/** Link the main checkout's shared, git-ignored folders into `worktree`; returns what was linked. */
export async function linkShared(root: string, worktree: string, shared: string[]): Promise<string[]> {
  const isDir = (rel: string): boolean => fs.statSync(path.join(root, rel), { throwIfNoEntry: false })?.isDirectory() ?? false
  const free = (rel: string): boolean => !occupied(path.join(worktree, rel)) && staysInside(worktree, rel)
  const wanted = unique(shared.flatMap((dir) => normalizeRel(dir) ?? [])).filter((rel) => isDir(rel) && free(rel))
  const shareable = await ignored(root, wanted)
  const linked: string[] = []
  for (const rel of wanted.filter((r) => shareable.has(r))) {
    const target = path.join(worktree, rel)
    try {
      await fsp.mkdir(path.dirname(target), { recursive: true })
      await linkDir(path.join(root, rel), target)
      linked.push(rel)
    } catch (e) {
      logWarn(`could not link ${target}: ${reason(e)}`)
    }
  }
  return linked
}

interface Size {
  entries: number
  bytes: number
}

/** How much a worktree's copies may take together. */
const BUDGET: Size = { entries: 50_000, bytes: 2 * 1024 ** 3 }

const over = (size: Size, budget: Size): boolean => size.entries > budget.entries || size.bytes > budget.bytes

/** What is at `file`; stops counting once past `budget`. */
export async function sizeOf(file: string, budget: Size): Promise<Size> {
  const size: Size = { entries: 0, bytes: 0 }
  const waiting = [file]
  while (waiting.length && !over(size, budget)) {
    const batch = waiting.splice(-64)
    size.entries += batch.length
    const stats = await Promise.all(batch.map((at) => (at === file ? fsp.stat(at) : fsp.lstat(at)).catch(() => null)))
    for (const [i, stat] of stats.entries()) {
      if (stat?.isFile()) size.bytes += stat.size
      else if (stat?.isDirectory()) for (const name of await fsp.readdir(batch[i]!).catch(() => [])) waiting.push(path.join(batch[i]!, name))
    }
  }
  return size
}

/** Copy `include` entries from `root` into `worktree`, within a budget; what is already there stays. Returns what was copied, and warnings. */
export async function copyIncludes(root: string, worktree: string, include: string[]): Promise<[copied: string[], warnings: string[]]> {
  const copied: string[] = []
  const warnings: string[] = []
  const left = { ...BUDGET }
  for (const entry of include) {
    // The list comes with the repository: `../../.ssh` must not reach outside either checkout.
    const rel = normalizeRel(entry)
    if (rel === null || !staysInside(worktree, rel)) {
      warnings.push(`${entry} not copied: not a path inside the repository`)
      continue
    }
    const target = path.join(worktree, rel)
    if (!fs.existsSync(path.join(root, rel)) || occupied(target)) continue
    // Where a link leads: a relative one would point elsewhere from the worktree.
    const source = canonical(path.join(root, rel))
    const size = await sizeOf(source, left)
    if (over(size, left)) {
      warnings.push(`${rel} not copied: over the copy budget (50,000 entries, 2 GiB)`)
      continue
    }
    left.entries -= size.entries
    left.bytes -= size.bytes
    try {
      // Shares the blocks with the original where the disk can. Links inside are made again, not followed.
      await fsp.cp(source, target, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE })
      copied.push(rel)
    } catch (e) {
      await fsp.rm(target, { recursive: true, force: true })
      warnings.push(`${rel} not copied: ${reason(e)}`)
    }
  }
  return [copied, warnings]
}

/** Link the shared folders, then copy the included files and the installed packages; `line` gets what was done. */
export async function linkAndCopy(root: string, worktree: string, cfg: WorktreeConfig, line: (text: string) => void): Promise<void> {
  for (const linked of await linkShared(root, worktree, cfg.shared)) line(`⇄ linked ${linked}`)
  const [copied, warnings] = await copyIncludes(root, worktree, cfg.include)
  for (const file of copied) line(`⧉ copied ${file}`)
  for (const warning of warnings) line(`⚠ ${warning}`)
  if (cfg.dependencies && cfg.setup.length === 0) await bringDependencies(root, worktree, line)
}
