import fs from 'node:fs'
import path from 'node:path'

const WINDOWS = process.platform === 'win32'
const KEEP_MS = 5000
const real = new Map<string, { at: number; path: string }>()

/** A path as text to compare: `/` separators, no `\\?\` prefix or trailing `/`, lower case on Windows. */
export function comparable(p: string): string {
  const s = p.replaceAll('\\', '/').replace(/^\/\/\?\/(UNC\/)?/i, (_, unc: string | undefined) => (unc ? '//' : '')).replace(/\/+$/, '')
  return WINDOWS ? s.toLowerCase() : s
}

/** Whether two paths are spelled the same (separators, trailing `/`, and case on Windows, aside). */
export function samePath(a: string, b: string): boolean {
  return a === b || comparable(a) === comparable(b)
}

/**
 * `p` resolved on disk (links, `..`), or as it is when it does not exist. Views ask this many times, so an answer is
 * kept for a few seconds; a missing path never is, so it resolves as soon as it exists.
 */
export function canonical(p: string): string {
  const now = performance.now()
  const known = real.get(p)
  if (known && now - known.at < KEEP_MS) return known.path
  try {
    const found = fs.realpathSync.native(p)
    if (real.size > 4096) real.clear()
    real.set(p, { at: now, path: found })
    return found
  } catch {
    return p
  }
}

/** A path of Windows as the shells of Unix write it; the system takes both. */
export const slashes = (p: string): string => p.replaceAll('\\', '/')

/** Whether `p` is the folder `dir` or in it, comparing real paths where they exist. */
export function inside(p: string, dir: string): boolean {
  const [inner, outer] = [comparable(canonical(p)), comparable(canonical(dir))]
  return inner !== '' && (inner === outer || inner.startsWith(`${outer}/`))
}

/** `dir`, its parent, and so on up to the root. */
export function* ancestors(dir: string): Generator<string> {
  for (let at = dir; ; ) {
    yield at
    const up = path.dirname(at)
    if (up === at) return
    at = up
  }
}

/** The text of an error for a message: the system's words for a file error, without Node's call and path. */
export function reason(e: unknown): string {
  if (!(e instanceof Error)) return String(e)
  const code = (e as NodeJS.ErrnoException).code
  return (code && REASONS[code]) || e.message
}

const REASONS: Record<string, string> = {
  ENOENT: 'No such file or directory',
  EACCES: 'Permission denied',
  EPERM: 'Operation not permitted',
  EEXIST: 'File exists',
  ENOTDIR: 'Not a directory',
  EISDIR: 'Is a directory',
  ENOTEMPTY: 'Directory not empty',
  EBUSY: 'The file is in use',
  ENOSPC: 'No space left on device',
  EROFS: 'Read-only file system',
  EMFILE: 'Too many open files'
}
