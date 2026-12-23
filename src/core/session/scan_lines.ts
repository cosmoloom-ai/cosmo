import fsp from 'node:fs/promises'
import { lineBlocks } from '../util/line_reader'

const PIECE = 1 << 20

/** Which lines to read: those that hold one of `any` and not `none`. */
export interface Marks {
  any: readonly string[]
  none?: string
}

/**
 * Goes through a long JSONL file and hands over only the lines with certain marks. They are looked for in the bytes, so
 * all the others (tool output, for the most part) cost next to nothing. Returns where the last complete line ends: the
 * place to go on from when the file has grown.
 */
export async function scanLines(file: string, from: number, marks: Marks, take: (line: string) => void, signal?: AbortSignal): Promise<number> {
  const handle = await fsp.open(file, 'r')
  let offset = from
  try {
    for await (const { bytes, end } of lineBlocks(handle, from, PIECE)) {
      if (signal?.aborted) break
      markedLines(bytes, marks, take)
      offset = end
    }
    return offset
  } finally {
    await handle.close()
  }
}

/** The marked lines of `bytes`, which ends with a line's end. */
function markedLines(bytes: Buffer, { any, none }: Marks, take: (line: string) => void): void {
  const next = any.map((mark) => ({ mark, at: bytes.indexOf(mark) }))
  while (true) {
    const found = next.filter(({ at }) => at >= 0)
    if (found.length === 0) return
    const first = Math.min(...found.map(({ at }) => at))
    const end = bytes.indexOf('\n', first)
    const line = bytes.subarray(bytes.lastIndexOf('\n', first) + 1, end)
    if (none === undefined || !line.includes(none)) take(line.toString('utf8'))
    for (const n of found) if (n.at < end) n.at = bytes.indexOf(n.mark, end)
  }
}
