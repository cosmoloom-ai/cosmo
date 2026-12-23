import fsp from 'node:fs/promises'
import path from 'node:path'
import { readBytes } from '../git/read'
import { run } from '../git/write'
import { userAsked } from '../git_trust'
import { mapLimit } from '../util/async'

/** A file as it was: git keeps the bytes as an object no branch points at, for about two weeks. */
type Kept = { kind: 'missing' } | { kind: 'link'; target: string } | { kind: 'file'; blob: string; mode: number }

const PER_COMMAND = 200

async function lookAt(top: string, files: readonly string[]): Promise<Kept[]> {
  const kept = await mapLimit(files, 16, async (file): Promise<Kept> => {
    const at = path.join(top, file)
    const stat = await fsp.lstat(at).catch(() => null)
    if (stat?.isSymbolicLink()) return { kind: 'link', target: await fsp.readlink(at) }
    return stat?.isFile() ? { kind: 'file', blob: '', mode: stat.mode } : { kind: 'missing' }
  })
  const there = files.flatMap((file, i) => (kept[i]!.kind === 'file' ? [{ file, i }] : []))
  for (let from = 0; from < there.length; from += PER_COMMAND) {
    const some = there.slice(from, from + PER_COMMAND)
    const hashes = (await run(top, ['hash-object', '-w', '--no-filters', '--', ...some.map(({ file }) => file)])).split('\n')
    some.forEach(({ i }, n) => ((kept[i] as { blob: string }).blob = hashes[n]!.trim()))
  }
  return kept
}

const same = (a: Kept, b: Kept): boolean => a.kind === b.kind && (a.kind !== 'link' || a.target === (b as typeof a).target) && (a.kind !== 'file' || a.blob === (b as typeof a).blob)

/** What undoing found: files that something else changed since are left alone. */
export interface Restored {
  /** Files that are not what `change` left. */
  left: string[]
}

/** Do something to files, and return how to put them back as they were. */
export const keeping = (top: string, files: readonly string[], change: () => Promise<void>): Promise<() => Promise<Restored>> =>
  userAsked(async () => {
    const before = await lookAt(top, files)
    await change()
    const after = await lookAt(top, files)
    return () =>
      userAsked(async () => {
        const now = await lookAt(top, files)
        const left: string[] = []
        await mapLimit(files, 8, async (file, i) => {
          if (same(before[i]!, now[i]!)) return
          if (same(after[i]!, now[i]!)) await putBack(top, file, before[i]!)
          else left.push(file)
        })
        return { left }
      })
  })

async function putBack(top: string, file: string, was: Kept): Promise<void> {
  const at = path.join(top, file)
  if (was.kind === 'missing') return fsp.rm(at, { force: true })
  await fsp.mkdir(path.dirname(at), { recursive: true })
  if (was.kind === 'link') {
    await fsp.rm(at, { force: true })
    return fsp.symlink(was.target, at)
  }
  await fsp.writeFile(at, await readBytes(top, ['cat-file', 'blob', was.blob]))
  await fsp.chmod(at, was.mode)
}
