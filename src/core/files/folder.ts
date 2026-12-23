import type { Dirent } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { asPrefix, changesScope, isIgnored, scopeAbove, scopeOf, userExcludes } from './ignore_scope'
import { naturalCmp } from './text'

/** One entry of a folder, as the file tree shows it. */
export interface FolderEntry {
  name: string
  dir: boolean
  /** A link; `dir` says what it leads to. */
  link: boolean
  /** git ignores it, or a folder it is in. */
  ignored: boolean
}

/** Folders of version control. */
const HIDDEN = new Set(['.git', '.jj'])

/** What is in the folder `rel` (`''`: the root), folders first, in name order. Reads this folder only, whatever is below it. */
export async function listFolder(root: string, rel: string): Promise<FolderEntry[]> {
  const dir = path.join(root, rel)
  const entries = (await fsp.readdir(dir, { withFileTypes: true })).filter(({ name }) => !HIDDEN.has(name))
  const [above, rules] = await Promise.all([scopeAbove(dir), userExcludes()])
  const names = entries.map(({ name }) => name).filter(changesScope)
  if ((await fsp.stat(path.join(dir, '.git')).catch(() => null)) !== null) names.push('.git')
  const scope = names.length ? await scopeOf(dir, above, names) : above
  const user = { rules, start: asPrefix(root).length }
  const base = asPrefix(root)

  const within = await isWithinIgnored(root, rel)
  const read = async (entry: Dirent): Promise<FolderEntry> => {
    const link = entry.isSymbolicLink()
    const isDir = entry.isDirectory() || (link && ((await fsp.stat(path.join(dir, entry.name)).catch(() => null))?.isDirectory() ?? false))
    // git counts a link as a file, whatever it leads to.
    const ignored = within || isIgnored(base + (rel ? `${rel}/${entry.name}` : entry.name), isDir && !link, scope, user)
    return { name: entry.name, dir: isDir, link, ignored }
  }
  return inOrder(await Promise.all(entries.map(read)))

  /** Whether the folder itself, or one above it, is ignored. */
  async function isWithinIgnored(top: string, folder: string): Promise<boolean> {
    if (!folder) return false
    const parts = folder.split('/')
    for (let depth = 1; depth <= parts.length; depth++) {
      const at = parts.slice(0, depth).join('/')
      if (isIgnored(base + at, true, await scopeAbove(path.join(top, at)), user)) return true
    }
    return false
  }
}

/** So many names are ordered by keys made once: comparing them one by one by the rules of a language takes too long. */
const MANY = 2000

function inOrder(entries: FolderEntry[]): FolderEntry[] {
  const folderFirst = (a: FolderEntry, b: FolderEntry): number => Number(b.dir) - Number(a.dir)
  if (entries.length < MANY) return entries.sort((a, b) => folderFirst(a, b) || naturalCmp(a.name, b.name))
  const keyed = entries.map((entry) => ({ entry, key: entry.name.toLowerCase().replace(/\d+/g, (digits) => digits.padStart(12, '0')) }))
  return keyed.sort((a, b) => folderFirst(a.entry, b.entry) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map(({ entry }) => entry)
}
