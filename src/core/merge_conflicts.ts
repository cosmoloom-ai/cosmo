/**
 * Merge conflicts in a file: each `<<<<<<<` … (`|||||||` base) … `=======` … `>>>>>>>` block has a current change (ours), with
 * diff3 markers the common ancestor, and an incoming change (theirs). A block is resolved in place; everything outside it is kept
 * byte for byte, line endings and a missing last newline too.
 */
import fs from 'node:fs'
import path from 'node:path'
import * as gitOps from './git_ops'
import { userAsked } from './git_trust'
import { type Choice, resolve } from './merge_conflicts/text'
import { replaceUnchanged } from './store'

export { type Block, blocks, type Choice, hasMarkers, nextIndex, resolve, sections, type Sections } from './merge_conflicts/text'

/** Ours is "us"; from git's status codes of unmerged paths. */
export type ConflictKind = 'both_modified' | 'both_added' | 'deleted_by_us' | 'deleted_by_them' | 'added_by_us' | 'added_by_them' | 'both_deleted'

const CODES: Record<string, ConflictKind> = {
  UU: 'both_modified',
  AA: 'both_added',
  DU: 'deleted_by_us',
  UD: 'deleted_by_them',
  AU: 'added_by_us',
  UA: 'added_by_them',
  DD: 'both_deleted'
}

export const ConflictKind = {
  /** Null for the codes of paths without a conflict. */
  fromCode: (code: string): ConflictKind | null => CODES[code] ?? null,
  /** The locale key of its name. */
  labelKey: (kind: ConflictKind): string => `conflict.kind_${kind}`,
  /** The locale key of what to do about it. */
  hintKey: (kind: ConflictKind): string => `conflict.hint_${kind}`
}

/**
 * Resolve block `block` (null: every block) of a file on disk; returns its new text. `shown` is the text the choice was made on: a
 * block is known only by its number in it, so when the file holds something else by now nothing is written and null comes back.
 */
export function resolveFile(file: string, shown: string, block: number | null, choice: Choice): string | null {
  if (!fs.readFileSync(file).equals(Buffer.from(shown))) return null
  const next = resolve(shown, block, choice)
  if (next === null) throw new Error(`no conflict #${block! + 1} in ${file}`)
  return replaceUnchanged(file, next, shown) ? next : null
}

/** Mark a conflicted path resolved: stage it as it is now, or its deletion when it is gone. */
export async function markResolved(cwd: string, file: string): Promise<void> {
  if (!file || path.isAbsolute(file) || file.split(/[/\\]/).includes('..')) throw new Error(`bad path: ${file}`)
  // A link counts as there even when it points nowhere.
  const there = fs.lstatSync(path.join(cwd, file), { throwIfNoEntry: false })
  const command = there ? ['add'] : ['rm', '-q', '--cached', '--ignore-unmatch']
  await userAsked(() => gitOps.run(cwd, ['--literal-pathspecs', ...command, '--', file]))
}
