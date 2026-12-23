import type { Terminal } from '@xterm/xterm'

/** Where the user had scrolled to in a terminal that is not on screen now. */
interface Place {
  /** The row at the top then, and the text from there on. */
  row: number
  lines: string[]
}
const LINES = 4
const places = new Map<string, Place>()

const textAt = (terminal: Terminal, row: number): string => terminal.buffer.active.getLine(row)?.translateToString(true) ?? ''

/** Remembers it when the terminal goes off the screen. At the end of the output there is nothing to remember. */
export function keepPlace(name: string, terminal: Terminal): void {
  const { active } = terminal.buffer
  places.delete(name)
  if (active.type === 'normal' && active.viewportY < active.baseY) places.set(name, { row: active.viewportY, lines: Array.from({ length: LINES }, (_, i) => textAt(terminal, active.viewportY + i)) })
}

/** Scrolls back to it. Rows may have gone at the top or changed their number since, so the text is looked for, near where it was first. */
export function backToPlace(name: string, terminal: Terminal): void {
  const place = places.get(name)
  if (!place) return
  places.delete(name)
  const { baseY } = terminal.buffer.active
  const isAt = (row: number): boolean => row >= 0 && row < baseY && place.lines.every((line, i) => textAt(terminal, row + i) === line)
  const first = Math.min(place.row, baseY)
  for (let away = 0; away <= Math.max(first, baseY - first); away++) {
    const found = [first - away, first + away].find(isAt)
    if (found !== undefined) return terminal.scrollToLine(found)
  }
}
