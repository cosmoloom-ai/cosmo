import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { IgnoreRules } from './ignore_rules'
import { asPrefix, changesScope, isIgnored, type Scope, scopeAbove, scopeOf, userExcludes } from './ignore_scope'
import { Slices } from '../util/slices'

/** How many folders are read at once. */
const READERS = 16

/** Folders of version control: never listed, never searched. */
const HIDDEN = new Set(['.git', '.jj'])

export interface WalkOptions {
  /** The folder to start in, relative to the root (default: the root itself). */
  from?: string
  /** Also go through what git ignores. */
  ignored?: boolean
  /** What to look at (`*.ts`) and what to leave out (`!*.min.js`): they go before every ignore file. */
  globs?: IgnoreRules
  signal?: AbortSignal
}

interface Folder {
  /** Relative to the root, with `/`. */
  rel: string
  scope: Scope | null
  /** It, or a folder above it, is ignored. */
  ignored: boolean
}

/** Something found: `rel` is relative to the root, with `/`. Return false to stop. */
export type Visit = (rel: string, entry: Dirent, ignored: boolean) => boolean

/**
 * Go through the files and folders of `root`, folders near the top first. Links are listed, not followed; a folder that
 * cannot be read is left out. Resolves when everything was visited, `visit` said to stop, or the signal came.
 */
export async function walk(root: string, options: WalkOptions, visit: Visit): Promise<void> {
  const { from = '', ignored: withIgnored = false, globs, signal } = options
  const base = asPrefix(root)
  const [above, rules] = await Promise.all([scopeAbove(path.join(root, from)), userExcludes()])
  const user = { rules, start: base.length }
  const slices = new Slices()
  let stopped = false

  const enter = async (folder: Folder): Promise<Folder[]> => {
    if (stopped || signal?.aborted) return []
    const dir = path.join(root, folder.rel)
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    const names = folder.ignored ? [] : entries.map((e) => e.name).filter(changesScope)
    const scope = names.length ? await scopeOf(dir, folder.scope, names) : folder.scope
    const inside: Folder[] = []
    for (const entry of entries) {
      if (slices.over()) await slices.pause()
      if (stopped || signal?.aborted) return []
      if (HIDDEN.has(entry.name)) continue
      const rel = folder.rel ? `${folder.rel}/${entry.name}` : entry.name
      const isDir = entry.isDirectory()
      const chosen = globs?.match(rel, isDir) ?? null
      if (chosen === false || (chosen === null && globs?.selective && !isDir)) continue
      const ignored = folder.ignored || (chosen === null && isIgnored(base + rel, isDir, scope, user))
      if (ignored && !withIgnored) continue
      if (isDir) inside.push({ rel, scope, ignored })
      if (!visit(rel, entry, ignored)) stopped = true
    }
    return inside
  }
  await spread({ rel: from, scope: above, ignored: false }, enter)
}

/** Run `enter` on `first` and on everything it leads to, a few at a time, in the order they were found. */
function spread<T>(first: T, enter: (item: T) => Promise<T[]>): Promise<void> {
  return new Promise((done, fail) => {
    const waiting = [first]
    let next = 0
    let running = 0
    const more = (): void => {
      while (running < READERS && next < waiting.length) {
        running++
        enter(waiting[next++]!).then((found) => {
          running--
          for (const item of found) waiting.push(item)
          more()
        }, fail)
      }
      if (running === 0) done()
    }
    more()
  })
}
