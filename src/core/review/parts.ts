import { type ChangedFile, checkoutState, type CheckoutState, type FileChange, isCosmoState, parseFiles, untrackedLines } from '../git/changes'
import { bothPaths } from '../git/diff'
import { readBounded, readBytes, safeRev } from '../git/read'
import { inIndex, inWorktree, isConflict } from '../git_ops'

/**
 * A checkout's changes in the parts a commit is made of: conflicts, what is staged, what is changed beside that, and what the branch
 * has committed. A file can be in several of them, with other lines in each.
 */
export interface Parts {
  state: CheckoutState
  conflict: ChangedFile[]
  staged: ChangedFile[]
  changed: ChangedFile[]
  committed: ChangedFile[]
}
export type PartName = Exclude<keyof Parts, 'state'>

/** `since`: where the branch started; null: nothing counts as committed. */
export async function changeParts(dir: string, since: string | null, known?: CheckoutState): Promise<Parts> {
  const state = known ?? (await checkoutState(dir))
  const own = state.changes.filter((c) => !isCosmoState(c.path))
  const [conflict, staged, changed] = [own.filter((c) => isConflict(c.code)), own.filter(inIndex), own.filter(inWorktree)]
  const [inCommit, beside, committed] = await Promise.all([
    staged.length ? filesOf(dir, ['--cached']) : [],
    withUntracked(dir, changed),
    since !== null && state.head !== null && since !== state.head ? filesOf(dir, [safeRev(since), state.head]) : []
  ])
  const lines = new Map(inCommit.map((f) => [f.path, f]))
  return {
    state,
    conflict: conflict.map((c) => ({ ...c, added: 0, removed: 0 })),
    staged: staged.map((c) => ({ ...c, ...linesIn(lines, c) })),
    changed: beside,
    committed: committed.filter((c) => !isCosmoState(c.path))
  }
}

/** Everything that differs from `rev`, committed or not. */
export async function changesSince(dir: string, rev: string): Promise<ChangedFile[]> {
  const [{ changes }, tracked] = await Promise.all([checkoutState(dir), filesOf(dir, [safeRev(rev)])])
  const untracked = await withUntracked(dir, changes.filter((c) => c.code === '??'))
  return [...tracked, ...untracked].filter((c) => !isCosmoState(c.path))
}

async function withUntracked(dir: string, changes: FileChange[]): Promise<ChangedFile[]> {
  const untracked = changes.filter((c) => c.code === '??')
  const [tracked, counts] = await Promise.all([
    untracked.length < changes.length ? filesOf(dir, []) : [],
    untrackedLines(dir, untracked.map((c) => c.path))
  ])
  const lines = new Map(tracked.map((f) => [f.path, f]))
  untracked.forEach((c, i) => lines.set(c.path, { ...c, added: counts[i]!, removed: 0 }))
  return changes.map((c) => ({ ...c, ...linesIn(lines, c) }))
}

const linesIn = (files: Map<string, ChangedFile>, { path }: FileChange): { added: number; removed: number } => ({ added: files.get(path)?.added ?? 0, removed: files.get(path)?.removed ?? 0 })

const filesOf = async (dir: string, what: string[]): Promise<ChangedFile[]> => parseFiles(await readBounded(dir, ['diff', '--raw', '--numstat', '-z', '-M', ...what, '--']))

/** What a file's diff compares: the parts as above, or a revision with the working tree. */
export type Between = { part: Exclude<PartName, 'conflict'>; since: string | null } | { rev: string }

const RANGE: Record<Exclude<PartName, 'conflict'>, (since: string | null) => string[]> = {
  staged: () => ['--cached'],
  changed: () => [],
  committed: (since) => [safeRev(since ?? 'HEAD'), 'HEAD']
}

/** One file's patch, byte for byte (as latin1), as `git apply` takes it whatever the user's settings for diffs are. */
export async function filePatch(dir: string, file: Pick<FileChange, 'path' | 'old_path'>, between: Between, context = 3): Promise<string> {
  const range = 'rev' in between ? [safeRev(between.rev)] : RANGE[between.part](between.since)
  const bytes = await readBytes(dir, ['--literal-pathspecs', 'diff', '-M', `-U${context}`, '--src-prefix=a/', '--dst-prefix=b/', ...range, '--', ...bothPaths(file)])
  return bytes.toString('latin1')
}
