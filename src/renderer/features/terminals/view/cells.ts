import type { IBuffer, IBufferLine } from '@xterm/xterm'

/** A cell: its column, and its row from the top of the history. */
export type Cell = readonly [x: number, y: number]

/** Rows that one long line may take. Longer ones are read in part. */
const MOST_ROWS = 40

/** A line of a program's output, which can take several rows. */
export interface Line {
  text: string
  /** Its first and last row. */
  first: number
  last: number
  /** The cell of a character of `text` (UTF-16); its end is the last cell of the character before. */
  cell(index: number): Cell
}

/** The characters of a row, one for each column; the second half of a wide one is empty. */
export function rowOf(line: IBufferLine | undefined, cols: number): string[] {
  return Array.from({ length: cols }, (_, x) => {
    const cell = line?.getCell(x)
    return !cell ? ' ' : cell.getWidth() === 0 ? '' : cell.getChars() || ' '
  })
}

/** The whole line row `y` is part of. */
export function lineAt(buffer: IBuffer, y: number, cols: number): Line {
  let first = y
  while (first > 0 && y - first < MOST_ROWS && buffer.getLine(first)?.isWrapped) first--
  let last = y
  while (last - first < MOST_ROWS && buffer.getLine(last + 1)?.isWrapped) last++
  const at: Cell[] = []
  let text = ''
  for (let row = first; row <= last; row++) {
    rowOf(buffer.getLine(row), cols).forEach((char, x) => {
      for (let i = 0; i < char.length; i++) at.push([x, row])
      text += char
    })
  }
  const whole = text.trimEnd()
  return { text: whole, first, last, cell: (index) => at[Math.min(index, at.length - 1)] ?? [0, y] }
}

/** Parts of rows between two cells, both included: what is marked on the screen. */
export function rowsBetween([x1, y1]: Cell, [x2, y2]: Cell, cols: number): { y: number; from: number; to: number }[] {
  return Array.from({ length: y2 - y1 + 1 }, (_, i) => ({ y: y1 + i, from: i === 0 ? x1 : 0, to: y1 + i === y2 ? x2 : cols - 1 }))
}
