import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { newId } from '../model'
import { userAsked } from '../git_trust'
import { run } from '../git/write'

/** Lines of a file's diff: removed ones by their old numbers, added ones by their new numbers. */
export interface Lines {
  removed: [from: number, to: number][]
  added: [from: number, to: number][]
}

const within = (ranges: Lines['added'], n: number): boolean => ranges.some(([from, to]) => n >= from && n <= to)
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

/**
 * The part of a patch that changes only `picked`. What is left out reads as if it had not happened: on the side the patch is applied to,
 * a line removed elsewhere is still there and one added elsewhere is not. `reverse`: it will be applied backwards, so the sides change
 * places. Null when none of the lines are in it.
 */
export function partOf(patch: string, picked: Lines, reverse: boolean): string | null {
  const lines = patch.split('\n')
  const first = lines.findIndex((line) => HUNK.test(line))
  if (first < 0) return null
  const out = lines.slice(0, first).filter((line) => !/^(old|new) mode /.test(line))
  let [moved, any] = [0, false]
  for (let at = first; at < lines.length; ) {
    const head = HUNK.exec(lines[at]!)
    if (!head) break
    let [oldNo, newNo, oldLeft, newLeft] = [Number(head[1]), Number(head[3]), Number(head[2] ?? 1), Number(head[4] ?? 1)]
    const [oldStart, newStart] = [oldNo, newNo]
    const body: string[] = []
    let [kept, hasPicked] = [false, false]
    for (at++; at < lines.length && (oldLeft > 0 || newLeft > 0 || lines[at]!.startsWith('\\')); at++) {
      const line = lines[at]!
      const sign = line[0]
      if (sign === '\\') {
        if (kept) body.push(line)
        continue
      }
      let shown: string | null = line
      if (sign === '-') {
        if (within(picked.removed, oldNo)) hasPicked = true
        else shown = reverse ? null : ` ${line.slice(1)}`
        oldNo++
        oldLeft--
      } else if (sign === '+') {
        if (within(picked.added, newNo)) hasPicked = true
        else shown = reverse ? ` ${line.slice(1)}` : null
        newNo++
        newLeft--
      } else {
        oldNo++
        newNo++
        oldLeft--
        newLeft--
      }
      kept = shown !== null
      if (shown !== null) body.push(shown)
    }
    if (!hasPicked) continue
    any = true
    const count = (not: string): number => body.filter((line) => line[0] !== not && line[0] !== '\\').length
    const [oldCount, newCount] = [count('+'), count('-')]
    // The side it is applied to keeps its numbers; the other one moves by what the hunks before changed.
    const [from, to] = reverse ? [newStart - moved, newStart] : [oldStart, oldStart + moved]
    out.push(`@@ -${from},${oldCount} +${to},${newCount} @@${head[5]}`, ...body)
    moved += newCount - oldCount
  }
  return any ? `${out.join('\n')}\n` : null
}

/** Apply a patch (as latin1) to the index or the working tree. All of it, or nothing when a line it needs is not there. */
export const applyPatch = (top: string, patch: string, to: 'index' | 'files', reverse: boolean): Promise<void> =>
  userAsked(async () => {
    const file = path.join(os.tmpdir(), `${newId('cosmo-patch')}.diff`)
    try {
      await fsp.writeFile(file, Buffer.from(patch, 'latin1'), { mode: 0o600 })
      await run(top, ['apply', '--whitespace=nowarn', ...(to === 'index' ? ['--cached'] : []), ...(reverse ? ['--reverse'] : []), file], { brief: true })
    } finally {
      await fsp.rm(file, { force: true })
    }
  })
