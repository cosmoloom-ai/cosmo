import { walk } from './walk'

/** The most entries a listing returns. */
export const LIST_LIMIT = 50_000
/** While a listing runs, what it found is handed over this often. */
const REPORT_MS = 50

/** One entry of the tree: a path relative to the root with `/` separators. A link counts as a file. */
export interface Entry {
  path: string
  dir: boolean
}

export interface ListOptions<T> {
  limit?: number
  signal?: AbortSignal
  /** Gets what was found since the last call, while the listing goes on. */
  onFound?: (found: T[]) => void
}

/** The files and folders git does not ignore, hidden ones too, empty folders too, `.git` never; in no particular order. */
export const list = (root: string, options: ListOptions<Entry> = {}): Promise<Entry[]> =>
  gather(root, false, options, (path, dir) => ({ path, dir }))

/** The files git ignores (Quick Open's second pass). */
export const listIgnored = (root: string, options: ListOptions<string> = {}): Promise<string[]> =>
  gather(root, true, options, (path, dir, ignored) => (ignored && !dir ? path : null))

async function gather<T>(
  root: string,
  ignored: boolean,
  options: ListOptions<T>,
  make: (path: string, dir: boolean, ignored: boolean) => T | null
): Promise<T[]> {
  const { limit = LIST_LIMIT, signal, onFound } = options
  const all: T[] = []
  let reported = 0
  let last = performance.now()
  const report = (): void => {
    if (reported < all.length) onFound?.(all.slice(reported))
    reported = all.length
    last = performance.now()
  }
  await walk(root, { ignored, signal }, (rel, entry, isIgnored) => {
    const item = make(rel, entry.isDirectory(), isIgnored)
    if (item !== null) all.push(item)
    if (onFound && performance.now() - last > REPORT_MS) report()
    return all.length < limit
  })
  if (!signal?.aborted) report()
  return all
}
