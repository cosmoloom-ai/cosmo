import path from 'node:path'
import { checkoutState, type DiffLine, diffSince, FileChange, isNotTrusted, parseDiff, readBounded, repository } from '../../core/git'
import type { FileChanges, GitLetters, Hunk } from '../../shared/files'

/** What git says about the files of a project, for the tree and the editor. Outside git, and where it may not run: nothing. */

/** The paths of a repository that is larger than the project, seen from the project; null for what is outside of it. */
function fromTop(root: string): (rel: string) => string | null {
  const top = repository(root)?.top ?? root
  const prefix = path.relative(top, root).replaceAll('\\', '/')
  if (!prefix) return (rel) => rel
  // An untracked folder may be above the project: then all of it is new.
  return (rel) => (rel.startsWith(`${prefix}/`) ? rel.slice(prefix.length + 1) : rel.endsWith('/') && `${prefix}/`.startsWith(rel) ? '/' : null)
}

export async function gitLetters(root: string): Promise<GitLetters> {
  if (!repository(root)) return {}
  try {
    // A folder of new files once, or a build folder nobody ignored would be a list of thousands.
    const { changes } = await checkoutState(root, { untracked: 'normal' })
    const place = fromTop(root)
    const letters: GitLetters = {}
    for (const change of changes) {
      const rel = place(change.path)
      if (rel !== null) letters[rel] = /^(DD|AU|UD|UA|DU|AA|UU)$/.test(change.code) ? '!' : FileChange.glyph(change)
    }
    return letters
  } catch (e) {
    if (isNotTrusted(e)) return {}
    throw e
  }
}

/** The changed places of a diff without context lines. */
export function hunksOf(lines: readonly DiffLine[]): FileChanges {
  const hunks: Hunk[] = []
  let [added, removed] = [0, 0]
  let hunk: Hunk | null = null
  for (const { kind, text, new_no } of lines) {
    if (kind === 'hunk') {
      const [, start = '0', count = '1'] = /\+(\d+)(?:,(\d+))? @@/.exec(text) ?? []
      // Of a place without new lines git names the line before it.
      hunk = { line: Number(start) + (count === '0' ? 1 : 0), lines: 0, old: [] }
      hunks.push(hunk)
    } else if (kind === 'added' && hunk) {
      hunk.lines++
      added++
      if (new_no !== null && hunk.lines === 1) hunk.line = new_no
    } else if (kind === 'removed' && hunk) {
      hunk.old.push(text)
      removed++
    }
  }
  return { hunks, added, removed }
}

const NONE: FileChanges = { hunks: [], added: 0, removed: 0 }

/** What of a file is not committed. A file git does not know yet has no marks: all of it would be marked. */
export async function fileChanges(root: string, rel: string): Promise<FileChanges> {
  if (!repository(root)) return NONE
  try {
    const out = await readBounded(root, ['--literal-pathspecs', 'diff', '-U0', '--no-color', '--no-ext-diff', 'HEAD', '--', rel])
    return hunksOf(parseDiff(out))
  } catch {
    // Not trusted, or nothing committed yet.
    return NONE
  }
}

/** The whole diff of a file against the last commit. */
export const fileDiff = (root: string, rel: string): Promise<DiffLine[]> => diffSince(root, null, { code: ' M', path: rel, old_path: null })
