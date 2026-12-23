import type { DiffHunk, DiffLine } from './types'

/** Lines kept around a change. */
const CONTEXT = 3
/** Above this many pairs of lines the changed part is shown as old, then new, without matching lines. */
const MAX_CELLS = 250_000

/** The lines of a text; an end of line at its end starts no new one. */
export function linesOf(text: string): string[] {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** The line diff from `before` to `after` as hunks. */
export function hunks(before: string, after: string): DiffHunk[] {
  const [a, b] = [linesOf(before), linesOf(after)]
  // Edits touch little: only what lies between the common start and end is compared.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const context = (text: string): DiffLine => ({ kind: 'context', text })
  const middle = compare(a.slice(start, a.length - end), b.slice(start, b.length - end))
  return group([...a.slice(0, start).map(context), ...middle, ...a.slice(a.length - end).map(context)])
}

/** A new file: every line added. */
export function added(content: string): DiffHunk[] {
  const lines = linesOf(content).map((text): DiffLine => ({ kind: 'added', text }))
  return lines.length > 0 ? [{ header: `@@ -0,0 +1,${lines.length} @@`, lines }] : []
}

/** Lines of `a` and `b` in one list by their longest common subsequence. */
function compare(a: string[], b: string[]): DiffLine[] {
  const out: DiffLine[] = []
  const [n, m] = [a.length, b.length]
  if (n * m > MAX_CELLS) return [...a.map((text): DiffLine => ({ kind: 'removed', text })), ...b.map((text): DiffLine => ({ kind: 'added', text }))]
  // common[i * width + j]: how many lines a[i..] and b[j..] have in common.
  const width = m + 1
  const common = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const at = i * width + j
      common[at] = a[i] === b[j] ? common[at + width + 1]! + 1 : Math.max(common[at + width]!, common[at + 1]!)
    }
  }
  let [i, j] = [0, 0]
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      out.push({ kind: 'context', text: a[i++]! })
      j++
    } else if (i < n && (j === m || common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      out.push({ kind: 'removed', text: a[i++]! })
    } else {
      out.push({ kind: 'added', text: b[j++]! })
    }
  }
  return out
}

/** Cut a whole diff into hunks with a few lines around each change. */
function group(lines: DiffLine[]): DiffHunk[] {
  const ranges: [start: number, end: number][] = []
  lines.forEach((line, i) => {
    if (line.kind === 'context') return
    const [start, end] = [Math.max(0, i - CONTEXT), Math.min(lines.length, i + CONTEXT + 1)]
    const last = ranges.at(-1)
    if (last && start <= last[1]) last[1] = end
    else ranges.push([start, end])
  })
  let at = 0
  let [oldNo, newNo] = [1, 1]
  return ranges.map(([start, end]) => {
    // Between hunks there is only context: both sides move alike.
    oldNo += start - at
    newNo += start - at
    at = end
    const part = lines.slice(start, end)
    const oldCount = part.filter((l) => l.kind !== 'added').length
    const newCount = part.filter((l) => l.kind !== 'removed').length
    const header = `@@ -${oldNo},${oldCount} +${newNo},${newCount} @@`
    oldNo += oldCount
    newNo += newCount
    return { header, lines: part }
  })
}

/** One file's part of an `apply_patch` patch. */
export interface PatchFile {
  path: string
  hunks: DiffHunk[]
}

const FILE = /^\*\*\* (Update|Add|Delete) File: (.*)$/

/** The files of a Codex patch (`*** Begin Patch`, `*** Update File: x`, …). */
export function parseApplyPatch(patch: string): PatchFile[] {
  const files: PatchFile[] = []
  for (const line of linesOf(patch)) {
    const head = FILE.exec(line)
    if (head) {
      files.push({ path: head[2]!.trim(), hunks: head[1] === 'Delete' ? [{ header: 'deleted', lines: [] }] : [] })
      continue
    }
    const file = files.at(-1)
    // Begin Patch, End Patch, Move to, End of File.
    if (!file || line.startsWith('*** ')) continue
    if (line.startsWith('@@')) {
      file.hunks.push({ header: line, lines: [] })
      continue
    }
    if (file.hunks.length === 0) file.hunks.push({ header: '@@', lines: [] })
    file.hunks.at(-1)!.lines.push(patchLine(line))
  }
  return files
}

function patchLine(line: string): DiffLine {
  if (line.startsWith('+')) return { kind: 'added', text: line.slice(1) }
  if (line.startsWith('-')) return { kind: 'removed', text: line.slice(1) }
  return { kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line }
}
