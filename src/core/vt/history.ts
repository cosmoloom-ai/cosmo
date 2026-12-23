import { Bytes } from './bytes'
import { BG, CELL, cellText, CODE_MASK, COMBINED, lineText, showsStyle, WIDTH_SHIFT } from './cells'
import { Pen } from './pen'
import type { Emulator, Line, Screen } from './xterm'

/** The rows on screen (what the program drew last) as text, without the blanks and the empty rows at their ends. */
export function screenLines(screen: Screen): string[] {
  const lines: string[] = []
  for (let y = screen.ybase; y < screen.lines.length; y++) lines.push(lineText(screen.lines.get(y)))
  while (lines.length && lines.at(-1) === '') lines.pop()
  return lines
}

/** Whether the last column of `line` was left empty because the wide character that starts `next` did not fit. */
function leavesGap(line: Line, next: Line, cols: number): boolean {
  return !(line._data[(cols - 1) * CELL]! & (CODE_MASK | COMBINED)) && next._data[0]! >>> WIDTH_SHIFT === 2
}

/**
 * Rows `from` to `to` (counted from the top of the history), as plain text or with their styles, rows the terminal wrapped
 * joined when `unwrap`; without the blanks at the ends of the lines and the empty lines at the end.
 */
export function rowsText(emulator: Emulator, screen: Screen, from: number, to: number, ansi: boolean, unwrap: boolean): string {
  const { cols } = emulator.terminal
  const end = Math.min(to, screen.lines.length - 1)
  const lines: string[] = []
  let text = ''
  for (let y = from; y <= end; y++) {
    const line = screen.lines.get(y)!
    const next = y < end ? screen.lines.get(y + 1) : undefined
    const joins = unwrap && next?.isWrapped === true
    const used = joins ? cols - (leavesGap(line, next, cols) ? 1 : 0) : ansi ? cols : line.getTrimmedLength()
    text += ansi ? styledText(emulator, line, used) : cellText(line, 0, used)
    if (joins) continue
    lines.push(ansi ? text : text.trimEnd())
    text = ''
  }
  while (lines.length && lines.at(-1) === '') lines.pop()
  return lines.join('\n')
}

/** Columns 0 to `to` of a row with SGR sequences, ending without a style. */
function styledText(emulator: Emulator, line: Line, to: number): string {
  let end = to
  while (end > 0 && cellText(line, end - 1, end).trim() === '' && !showsStyle(line, end - 1)) end--
  const out = new Bytes()
  const pen = new Pen(
    (text) => out.text(text),
    (id) => emulator.core._oscLinkService.getLinkData(id)
  )
  let start = 0
  for (let x = 1; x <= end; x++) {
    const [a, b] = [start * CELL, x * CELL]
    const same = x < end && line._data[a + 1] === line._data[b + 1] && line._data[a + 2] === line._data[b + 2]
    if (same && !(line._data[b + 2]! & BG.extended)) continue
    pen.set(line._data[a + 1]!, line._data[a + 2]!, line._extendedAttrs[start])
    out.text(cellText(line, start, x))
    start = x
  }
  pen.reset()
  return out.take().toString('utf8')
}
