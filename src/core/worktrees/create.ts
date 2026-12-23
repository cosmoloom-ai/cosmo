import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createWorktree, userAsked } from '../git'
import { dir as home } from '../home'
import { slug } from '../model'
import { canonical, comparable, samePath } from '../util/paths'
import { prepareWorktree, type WorktreeConfig } from '../worktree_setup'
import { fireWorktree } from './hooks'
import { findBranch } from './list'
import { projectIn } from './project'

export const defaultBase = (): string => path.join(home(), '.cosmo', 'worktrees')

/** FNV-1a's low 32 bits: they depend on nothing above them, so 32-bit math is enough. */
function hash(text: string): string {
  let h = 0x84222325
  for (const byte of Buffer.from(text)) h = Math.imul(h ^ byte, 0x1b3)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** The repository's folder under `base`. The hash of its path keeps two checkouts with the same name apart. */
export function repoDir(base: string, repoRoot: string): string {
  const name = path.basename(repoRoot)
  return path.join(base, `${name ? slug(name) : 'repo'}-${hash(comparable(canonical(repoRoot)))}`)
}

/** Where the worktree for `branch` goes: one folder deep, so slashes in the branch become `-`. */
export function pathFor(base: string, repoRoot: string, branch: string): string {
  const parts = branch.split('/').filter(Boolean)
  return path.join(repoDir(base, repoRoot), parts.map((part) => part.replace(/[^A-Za-z0-9\-_.]/gu, '-')).join('-') || 'worktree')
}

/**
 * `pathFor`, or that with `-2`, `-3`… while the folder holds something other than the branch's own worktree: `feat/a` and `feat-a`
 * share a name, and so do `Feat` and `feat` on a disk that ignores case.
 */
export async function freePathFor(base: string, repoRoot: string, branch: string): Promise<string> {
  const first = pathFor(base, repoRoot, branch)
  const own = await findBranch(repoRoot, branch)
  for (let n = 1; n < 1000; n++) {
    const folder = n === 1 ? first : `${first}-${n}`
    if (isFree(folder) || (own && samePath(canonical(own.path), canonical(folder)))) return folder
  }
  throw new Error(`no free folder for ${branch} beside ${first}`)
}

/** Nothing is there, or an empty folder, which git fills. */
export function isFree(folder: string): boolean {
  try {
    return fs.readdirSync(folder).length === 0
  } catch {
    return fs.lstatSync(folder, { throwIfNoEntry: false }) === undefined
  }
}

/** Longest part of a task's title in its branch name. */
const MAX_SLUG = 48

/** Letters without an accented form of their own. */
const PLAIN: Record<string, string> = { ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th' }

/** `text` with plain letters for accented ones (`Giriş` → `Giris`), so that a branch name still reads. */
export const withoutAccents = (text: string): string =>
  text.replace(/[ıßæœøłđðþ]/gi, (letter) => PLAIN[letter.toLowerCase()] ?? letter).normalize('NFD').replace(/\p{M}/gu, '')

/** `cosmo/<slug of the title>`, with `-2`, `-3`… when `taken` (the local branches) has it already, in any case. */
export function taskBranchName(title: string, taken: readonly string[]): string {
  // Two branches that differ only in case are one file on most disks.
  const used = new Set(taken.map((branch) => branch.toLowerCase()))
  const plain = withoutAccents(title)
  const words = /[a-z0-9]/i.test(plain) ? slug(plain).slice(0, MAX_SLUG).replace(/-$/, '') : 'task'
  for (let n = 1; ; n++) {
    const branch = `cosmo/${words}${n === 1 ? '' : `-${n}`}`
    if (!used.has(branch)) return branch
  }
}

/**
 * Create a worktree for `branch` (an existing one, or a new one from `startPoint`) at its place under `base`, copy the configured
 * files and run the setup scripts; `line` gets their output. A branch that has a worktree keeps it.
 */
export function create(root: string, base: string, branch: string, startPoint: string | null, cfg: WorktreeConfig, line: (text: string) => void): Promise<string> {
  return userAsked(async () => {
    const existing = await findBranch(root, branch)
    if (existing) return existing.path
    const folder = await freePathFor(base, root, branch)
    await fsp.mkdir(path.dirname(folder), { recursive: true })
    if (!(await createWorktree(root, folder, branch, startPoint))) return folder
    if (!(await prepareWorktree(root, projectIn(root, folder), cfg, line))) throw new Error('worktree setup failed (.cosmo/worktree.json)')
    fireWorktree(root, 'worktree.created', folder, branch)
    return folder
  })
}
