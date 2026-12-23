import type { Terminal } from '@xterm/xterm'
import { type Pos, Text } from '../../../../core/copy_mode'
import { rowOf } from './cells'
import type { Marks } from './marks'

export type CopyState = 'moving' | 'selecting'

interface Host {
  /** What the hint says; null: it is over. */
  state(state: CopyState | null): void
  copy(): void
  find(): void
  /** To the next match in the direction, from the cursor; null: there is none. */
  match(older: boolean): Pos | null
}

/** Moves a cursor through all a terminal shows with the keys of vi, selects with it and copies: a terminal without the mouse. */
export class CopyMode {
  private at: Pos
  private anchor: { at: Pos; lines: boolean } | null = null

  constructor(private readonly terminal: Terminal, private readonly marks: Marks, private readonly host: Host) {
    const { active } = terminal.buffer
    // Where the program's cursor is, or where the user looks.
    const y = active.viewportY === active.baseY ? active.baseY + active.cursorY : active.viewportY + terminal.rows - 1
    this.at = [Math.min(active.cursorX, terminal.cols - 1), y]
    terminal.clearSelection()
    this.show()
  }

  /** The history lost its oldest rows: everything is higher now. */
  shift(rows: number): void {
    const up = ([x, y]: Pos): Pos => [x, Math.max(y - rows, 0)]
    this.at = up(this.at)
    if (this.anchor) this.anchor.at = up(this.anchor.at)
    this.show(false)
  }

  /** The find box went to a match. */
  goTo(at: Pos): void {
    this.at = at
    this.show()
  }

  key(event: KeyboardEvent): void {
    const { terminal } = this
    const { key, ctrlKey: ctrl } = event
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(key)) return
    const text = new Text(terminal.buffer.active.length, terminal.cols, (y) => rowOf(terminal.buffer.active.getLine(y), terminal.cols))
    const [x, y] = this.at
    const [page, half] = [Math.max(terminal.rows - 1, 1), Math.max(Math.floor(terminal.rows / 2), 1)]
    const down = (rows: number): Pos => text.moveRows(this.at, rows)
    if (ctrl) {
      const rows = { b: -page, f: page, u: -half, d: half }[key.toLowerCase()]
      if (rows !== undefined) return this.goTo(down(rows))
      if (key.toLowerCase() === 'c') this.leave()
      return
    }
    const moves: Record<string, () => Pos> = {
      h: () => [Math.max(x - 1, 0), y], ArrowLeft: () => [Math.max(x - 1, 0), y], l: () => [Math.min(x + 1, terminal.cols - 1), y], ArrowRight: () => [Math.min(x + 1, terminal.cols - 1), y],
      j: () => down(1), ArrowDown: () => down(1), k: () => down(-1), ArrowUp: () => down(-1),
      w: () => text.wordForward(this.at, false), W: () => text.wordForward(this.at, true), b: () => text.wordBack(this.at, false), B: () => text.wordBack(this.at, true),
      e: () => text.wordEnd(this.at, false), E: () => text.wordEnd(this.at, true),
      0: () => [0, y], Home: () => [0, y], '^': () => [text.lineStart(y), y], $: () => [text.lineEnd(y), y], End: () => [text.lineEnd(y), y],
      g: () => [0, 0], G: () => text.bottom(), '{': () => [0, text.paragraph(y, false)], '}': () => [0, text.paragraph(y, true)], PageUp: () => down(-page), PageDown: () => down(page),
      n: () => this.host.match(true) ?? this.at, N: () => this.host.match(false) ?? this.at
    }
    const move = Object.hasOwn(moves, key) ? moves[key] : undefined
    if (move) return this.goTo(move())
    if (key === 'v' || key === ' ' || key === 'V') return this.select(key === 'V')
    if (key === '/' || key === '?') return this.host.find()
    if (key === 'y' || key === 'Enter') {
      if (this.anchor) this.host.copy()
      return this.leave()
    }
    if (key === 'q') return this.leave()
    if (key !== 'Escape') return
    if (!this.anchor) return this.leave()
    this.anchor = null
    this.show()
  }

  leave(): void {
    this.marks.cursor = null
    this.marks.update()
    this.terminal.clearSelection()
    this.host.state(null)
  }

  private select(lines: boolean): void {
    this.anchor = this.anchor?.lines === lines ? null : { at: this.anchor?.at ?? this.at, lines }
    this.show()
  }

  private show(follow = true): void {
    const { terminal, anchor, at } = this
    const { viewportY: top } = terminal.buffer.active
    if (follow && at[1] < top) terminal.scrollToLine(at[1])
    else if (follow && at[1] >= top + terminal.rows) terminal.scrollToLine(at[1] - terminal.rows + 1)
    if (anchor) {
      const [from, to] = [anchor.at, at].sort((a, b) => a[1] - b[1] || a[0] - b[0]) as [Pos, Pos]
      if (anchor.lines) terminal.selectLines(from[1], to[1])
      else terminal.select(from[0], from[1], (to[1] - from[1]) * terminal.cols + to[0] - from[0] + 1)
    } else terminal.clearSelection()
    this.marks.cursor = at
    this.marks.update()
    this.host.state(anchor ? 'selecting' : 'moving')
  }
}
