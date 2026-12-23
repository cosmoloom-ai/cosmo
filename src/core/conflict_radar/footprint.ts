import fsp from 'node:fs/promises'
import path from 'node:path'
import { commitFact } from '../commit_facts'
import { checkoutState, isCosmoState, readBounded } from '../git'
import { patchFiles } from '../patch'
import { mapLimit } from '../util/async'

/**
 * A change in lines of the base, doubled so that an insertion has a place of its own: line `n` is `2n`, the gap after it `2n + 1`.
 * Lines `s` to `e` replaced are `[2s, 2e]`; lines inserted after line `a` are `[2a + 1, 2a + 1]`.
 */
export type Span = [first: number, last: number]

/** The base lines a change touches; an insertion after line `a` touches the two lines it goes between. */
export const baseLines = ([first, last]: Span): Range => [Math.max(1, Math.floor(first / 2)), Math.max(1, Math.ceil(last / 2))]

export type Range = [from: number, to: number]

/** What a checkout did to one file; `whole`: it is binary. */
export type Touch = { kind: 'lines'; spans: Span[] } | { kind: 'whole' | 'added' | 'deleted' }

/** Everything one checkout changed against the base. */
export interface Footprint {
  /** The commit its lines count from; null when it shares none with the base. */
  base: string | null
  files: Map<string, Touch>
}

/** What each file of a `git diff -U0 --no-renames` went through. */
export function parseDiff(patch: string): Map<string, Touch> {
  const files = new Map<string, Touch>()
  for (const { path: file, start, end } of patchFiles(patch)) {
    const touch = touchOf(patch.slice(start, end))
    if (touch && !isCosmoState(file)) files.set(file, touch)
  }
  return files
}

function touchOf(patch: string): Touch | null {
  // Text of the file always comes after a hunk's header and has a sign before it, so these are never lines of the file.
  const header = patch.split(/^@@ /m, 1)[0]!
  if (/^new file mode/m.test(header)) return { kind: 'added' }
  if (/^deleted file mode/m.test(header)) return { kind: 'deleted' }
  if (/^(Binary files |GIT binary patch)/m.test(header)) return { kind: 'whole' }
  const spans = [...patch.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)].map(([, start, count = '1']) => span(Number(start), Number(count)))
  // Without a hunk only its mode changed.
  return spans.length ? { kind: 'lines', spans } : null
}

export const span = (start: number, count: number): Span => (count ? [2 * start, 2 * (start + count - 1)] : [2 * start + 1, 2 * start + 1])

/** The most untracked files a footprint lists: a build or vendor folder that is not ignored says nothing about clashes, and costs. */
const UNTRACKED_MAX = 2000

/** A checkout as it is now. */
interface Look {
  head: string
  untracked: string[]
  /** The same while nothing in the checkout changes. */
  stamp: string
}

async function look(checkout: string): Promise<Look> {
  const { head, changes } = await checkoutState(checkout)
  const untracked = changes.filter((c) => c.code === '??' && !isCosmoState(c.path)).map((c) => c.path).slice(0, UNTRACKED_MAX)
  const tracked = changes.filter((c) => c.code !== '??')
  const times = await mapLimit([...tracked.map((c) => c.path), ...untracked], 32, async (file) => {
    const stat = await fsp.lstat(path.join(checkout, file)).catch(() => null)
    return stat && [stat.mtimeMs, stat.size]
  })
  return { head: head ?? '', untracked, stamp: JSON.stringify([head, tracked, untracked, times]) }
}

/** Reads footprints, keeping what a commit or an unchanged checkout has already answered. */
export class Footprints {
  private kept = new Map<string, { stamp: string; print: Footprint }>()

  /** What `checkout` changed against the commit `base`. The same object as long as nothing changed. */
  async of(checkout: string, base: string): Promise<Footprint> {
    const { head, untracked, stamp: seen } = await look(checkout)
    const stamp = `${base}\n${seen}`
    const known = this.kept.get(checkout)
    if (known?.stamp === stamp) return known.print

    const from = (await commitFact(checkout, 'merge-base', base, head).catch(() => '')).trim() || null
    // Prefixes are spelled out: the user's `diff.noprefix` or `diff.mnemonicPrefix` would change them.
    const options = ['-U0', '--no-renames', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/']
    const files = parseDiff(await readBounded(checkout, ['diff', ...options, from ?? base]))
    for (const file of untracked) files.set(file, { kind: 'added' })
    const print = { base: from, files }
    this.kept.set(checkout, { stamp, print })
    return print
  }

  /** Forget the checkouts that are not looked at any more. */
  keep(checkouts: Set<string>): void {
    for (const checkout of this.kept.keys()) if (!checkouts.has(checkout)) this.kept.delete(checkout)
  }
}

/** The files that differ between two commits; null when git cannot tell. */
export async function changedBetween(checkout: string, a: string, b: string): Promise<Set<string> | null> {
  const [x, y] = a < b ? [a, b] : [b, a]
  const out = await commitFact(checkout, 'diff', '--name-only', '--no-renames', '-z', x, y).catch(() => null)
  return out === null ? null : new Set(out.split('\0').filter(Boolean))
}
