import fs from 'node:fs'
import path from 'node:path'
import { isNotTrusted } from '../git_trust'
import { isBinary, type FileChange } from './changes'
import { readBounded, readBytes, safeRev } from './read'

export type LineKind = 'context' | 'added' | 'removed' | 'hunk' | 'meta'

export interface DiffLine {
  kind: LineKind
  old_no: number | null
  new_no: number | null
  text: string
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
/** What the header of a file says that the panel shows elsewhere. */
const HEADER = /^(diff |index |--- |\+\+\+ )/

/** The lines of a unified diff, numbered. */
export function parseDiff(text: string): DiffLine[] {
  const lines: DiffLine[] = []
  let [oldNo, newNo] = [0, 0]
  // Lines the present hunk still has: in it a line may well start like a header (`--- `, a removed `-- `).
  let [oldLeft, newLeft] = [0, 0]
  for (const raw of split(text)) {
    const sign = raw[0]
    if (oldLeft > 0 || newLeft > 0) {
      if (sign === '+') {
        lines.push({ kind: 'added', old_no: null, new_no: newNo++, text: raw.slice(1) })
        newLeft--
        continue
      }
      if (sign === '-') {
        lines.push({ kind: 'removed', old_no: oldNo++, new_no: null, text: raw.slice(1) })
        oldLeft--
        continue
      }
      if (sign === ' ' || raw === '') {
        lines.push({ kind: 'context', old_no: oldNo++, new_no: newNo++, text: raw.slice(1) })
        oldLeft--
        newLeft--
        continue
      }
    }
    const hunk = HUNK.exec(raw)
    if (hunk) {
      ;[oldNo, oldLeft, newNo, newLeft] = [Number(hunk[1]), Number(hunk[2] ?? 1), Number(hunk[3]), Number(hunk[4] ?? 1)]
      lines.push({ kind: 'hunk', old_no: null, new_no: null, text: raw })
    } else if (!HEADER.test(raw)) lines.push({ kind: 'meta', old_no: null, new_no: null, text: raw })
  }
  return lines
}

/** The lines of a text, whatever its line ends; a last line end starts no line. */
function split(text: string): string[] {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** The diff of one file since `since`, or of what is not committed when it is null, with `context` lines around each change. */
export async function diffSince(dir: string, since: string | null, change: FileChange, context = 3): Promise<DiffLine[]> {
  if (change.code === '??') {
    const text = await readFile(dir, change.path)
    return split(text ?? '').map((line, i) => ({ kind: 'added', old_no: null, new_no: i + 1, text: line }))
  }
  const diff = (from: string): Promise<string> => readBounded(dir, ['--literal-pathspecs', 'diff', '-M', `-U${context}`, from, '--', ...bothPaths(change)])
  if (since !== null) return parseDiff(await diff(safeRev(since)))
  return parseDiff(
    await diff('HEAD').catch((e: unknown) => {
      if (isNotTrusted(e)) throw e
      // Before the first commit there is no HEAD.
      return diff('--cached')
    })
  )
}

/** With only its new path a renamed file would show as a new one. */
export const bothPaths = ({ path: file, old_path }: Pick<FileChange, 'path' | 'old_path'>): string[] => (old_path ? [old_path, file] : [file])

/** Files above this size are not shown as text. */
export const MAX_TEXT_FILE = 2_000_000

/** A text file of a checkout with `\n` line ends; null when it is too large, binary or not there. */
export async function readFile(root: string, rel: string): Promise<string | null> {
  const file = path.join(root, rel)
  try {
    const stat = await fs.promises.stat(file)
    if (!stat.isFile() || stat.size > MAX_TEXT_FILE) return null
    const bytes = await fs.promises.readFile(file)
    return isBinary(bytes) ? null : bytes.toString('utf8').replaceAll('\r\n', '\n')
  } catch {
    return null
  }
}

/** A file's bytes at a revision; null when it is not there. */
export const showBytes = (dir: string, rev: string, file: string): Promise<Buffer | null> => readBytes(dir, ['show', `${safeRev(rev)}:${file}`]).catch(() => null)

/** Images a diff can show side by side. */
export const isImagePath = (file: string): boolean => /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i.test(file)
