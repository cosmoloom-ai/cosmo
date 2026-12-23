import type { IBuffer } from '@xterm/xterm'
import { type Cell, lineAt } from './cells'

/** Text found in a terminal, from its first to its last cell. */
export interface Match {
  from: Cell
  to: Cell
}

/** More are not counted. */
export const MOST_MATCHES = 10_000
/** The window draws in between. */
const SLICE_MS = 6

interface Source {
  buffer: IBuffer
  cols: number
}

const pause = (): Promise<void> => new Promise((go) => setTimeout(go))

/**
 * Finds `words` in the whole history from the newest line to the oldest, in small slices, so that a long history stalls nothing.
 * Capital letters count when there is one in `words`. `found` gets the matches so far, the newest first; the last call has `done`.
 */
export async function search({ buffer, cols }: Source, words: string, stop: AbortSignal, found: (matches: readonly Match[], done: boolean) => void): Promise<void> {
  const matches: Match[] = []
  const exact = words !== words.toLowerCase()
  const wanted = exact ? words : words.toLowerCase()
  let began = performance.now()
  for (let y = buffer.length - 1; y >= 0 && matches.length < MOST_MATCHES; y--) {
    if (performance.now() - began > SLICE_MS) {
      found(matches, false)
      await pause()
      if (stop.aborted) return
      began = performance.now()
    }
    // A line that goes on in the next row is read with its last one.
    const row = buffer.getLine(y)
    if (!row) continue
    if (!row.isWrapped && !buffer.getLine(y + 1)?.isWrapped) {
      const text = row.translateToString(true)
      if (!(exact ? text : text.toLowerCase()).includes(wanted)) continue
    }
    const line = lineAt(buffer, y, cols)
    // Lower case can be longer (İ): then its places are not those of the text.
    const lower = line.text.toLowerCase()
    const text = exact || lower.length !== line.text.length ? line.text : lower
    const here: Match[] = []
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) here.push({ from: line.cell(at), to: line.cell(at + wanted.length - 1) })
    matches.push(...here.reverse())
    y = line.first
  }
  found(matches, true)
}
