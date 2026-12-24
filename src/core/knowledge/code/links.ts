import path from 'node:path'
import { isTest } from './resolve'

/** What the code says about boxes that each name some of it. */
export interface CodeLinks {
  /** The code of one box uses that of another, by their places in the list; `via`: one of the imports, `count`: how many files do so. */
  joined: { from: number; to: number; via: [from: string, to: string]; count: number }[]
  /** Folders beside those of the boxes that no box names, with a file in each. */
  outside: { folder: string; file: string }[]
}

export interface Import {
  from: string
  /** A file, or a folder with `/` at its end. */
  to: string
}

/** Two boxes side by side show how the project is divided; one says nothing about its neighbours. */
const LEAST_BESIDE = 2
const MOST_OUTSIDE = 8

/** The part of a path or pattern before its first sign of a pattern: `src/cart` of `src/cart/**`. */
const baseOf = (named: string): string => {
  const parts = named.split('/')
  const at = parts.findIndex((part) => /[*?[{]/.test(part))
  return (at < 0 ? parts : parts.slice(0, at)).join('/')
}

/** `src/cart/add.ts:12` and `./src/cart/` as the index writes them. */
const plain = (named: string): string => named.trim().replace(/:\d+(-\d+)?$/, '').replace(/#.*$/, '').replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')

function matcher(named: string): (file: string) => boolean {
  const base = baseOf(named)
  const inBase = (file: string): boolean => base === '' || file === base || file.startsWith(`${base}/`)
  if (base === named || /^\*\*(\/\*)?$/.test(named.slice(base.length).replace(/^\//, ''))) return inBase
  return (file) => inBase(file) && path.posix.matchesGlob(file, named)
}

/**
 * Compare `boxes`, each with the paths and patterns it names, with the imports of the project. Only what is certain counts: a file that two
 * boxes name says nothing about either, and neither does a test.
 */
export function linksOf(boxes: readonly (readonly string[])[], files: readonly string[], imports: readonly Import[], isCode: (file: string) => boolean): CodeLinks {
  const named = boxes.flatMap((paths, box) => paths.map(plain).filter(Boolean).map((one) => ({ box, base: baseOf(one), has: matcher(one) })))
  /** The boxes of a file: of several that hold it the ones that name it closest, as `src/cart` does within `src`. */
  const owners = new Map<string, number[]>()
  for (const file of files) {
    const found = named.filter(({ has }) => has(file))
    if (found.length === 0) continue
    const closest = Math.max(...found.map(({ base }) => base.length))
    owners.set(file, [...new Set(found.filter(({ base }) => base.length === closest).map(({ box }) => box))])
  }
  const inFolder = new Map<string, Set<number>>()
  for (const [file, of] of owners) {
    const folder = `${path.posix.dirname(file)}/`
    const all = inFolder.get(folder) ?? new Set()
    for (const box of of) all.add(box)
    inFolder.set(folder, all)
  }

  const joined = new Map<string, CodeLinks['joined'][number] & { files: Set<string> }>()
  for (const { from, to } of imports) {
    const [user, used] = [owners.get(from), to.endsWith('/') ? [...(inFolder.get(to) ?? [])] : owners.get(to)]
    if (user?.length !== 1 || used?.length !== 1 || user[0] === used[0] || isTest(from)) continue
    const key = `${user[0]} ${used[0]}`
    const one = joined.get(key) ?? { from: user[0]!, to: used[0]!, via: [from, to], count: 0, files: new Set() }
    one.files.add(from)
    joined.set(key, one)
  }

  const beside = new Map<string, Set<string>>()
  for (const { base } of named) {
    if (!files.some((file) => file.startsWith(`${base}/`))) continue
    const parent = path.posix.dirname(base)
    beside.set(parent, (beside.get(parent) ?? new Set()).add(base))
  }
  const outside = new Map<string, string>()
  for (const [parent, folders] of beside) {
    if (folders.size < LEAST_BESIDE) continue
    const start = parent === '.' ? '' : `${parent}/`
    const covered = new Set<string>()
    const others = new Map<string, string>()
    for (const file of files) {
      const end = file.startsWith(start) ? file.indexOf('/', start.length) : -1
      if (end < 0) continue
      const folder = file.slice(0, end)
      if (owners.has(file)) covered.add(folder)
      else if (!others.has(folder) && !isTest(file) && isCode(file)) others.set(folder, file)
    }
    for (const [folder, file] of others) if (!covered.has(folder)) outside.set(folder, file)
  }
  return {
    joined: [...joined.values()].map(({ files: users, ...one }) => ({ ...one, count: users.size })).sort((a, b) => b.count - a.count),
    outside: [...outside].map(([folder, file]) => ({ folder, file })).slice(0, MOST_OUTSIDE)
  }
}
