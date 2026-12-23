/** The motions of keyboard copy mode, as vi defines them, over a grid of characters. No Node here: the window uses it. */

/** A cell: its column, and its row from the top of the history. */
export type Pos = readonly [x: number, y: number]

type Kind = 'blank' | 'word' | 'mark'

export class Text {
  private readonly seen = new Map<number, readonly string[]>()

  /** `read` gives a row's characters, one for each column (the second half of a wide one is empty). */
  constructor(
    private readonly rows: number,
    private readonly cols: number,
    private readonly read: (y: number) => readonly string[]
  ) {}

  /** The start of the next word (`w`, `W`). `big`: anything between blanks is a word. */
  wordForward(from: Pos, big: boolean): Pos {
    const end = this.runEdge(from, 1, big)
    const after = this.step(end, 1)
    return after ? this.skipBlanks(after, 1) : end
  }

  /** The start of this word, or of the one before (`b`, `B`). */
  wordBack(from: Pos, big: boolean): Pos {
    const before = this.step(from, -1)
    return before ? this.runEdge(this.skipBlanks(before, -1), -1, big) : from
  }

  /** The end of this word, or of the next one (`e`, `E`). */
  wordEnd(from: Pos, big: boolean): Pos {
    const after = this.step(from, 1)
    return after ? this.runEdge(this.skipBlanks(after, 1), 1, big) : from
  }

  /** The column of the first character that is not blank (`^`). */
  lineStart(y: number): number {
    return Math.max(this.row(y).findIndex(isText), 0)
  }

  /** The column of the last character that is not blank (`$`). */
  lineEnd(y: number): number {
    return Math.max(this.row(y).findLastIndex(isText), 0)
  }

  /** The next (`}`) or previous (`{`) blank row past the text at `y`; the first or last row when there is none. */
  paragraph(y: number, forward: boolean): number {
    const by = forward ? 1 : -1
    const inside = (at: number): boolean => at >= 0 && at < this.rows
    while (inside(y) && this.isBlank(y)) y += by
    while (inside(y) && !this.isBlank(y)) y += by
    return Math.min(Math.max(y, 0), this.rows - 1)
  }

  /** The first cell of the last row (`G`). */
  bottom(): Pos {
    return [0, this.rows - 1]
  }

  /** `by` rows further, inside the grid. */
  moveRows([x, y]: Pos, by: number): Pos {
    return [x, Math.min(Math.max(y + by, 0), this.rows - 1)]
  }

  private row(y: number): readonly string[] {
    let row = this.seen.get(y)
    if (!row) this.seen.set(y, (row = this.read(y)))
    return row
  }

  private isBlank(y: number): boolean {
    return !this.row(y).some(isText)
  }

  private kind([x, y]: Pos, big: boolean): Kind {
    const char = this.row(y)[x] ?? ''
    return !isText(char) ? 'blank' : big || /[\p{L}\p{N}_]/u.test(char) ? 'word' : 'mark'
  }

  /** The next cell in reading order; null past the end of the grid. */
  private step([x, y]: Pos, by: 1 | -1): Pos | null {
    if (x + by >= 0 && x + by < this.cols) return [x + by, y]
    return y + by >= 0 && y + by < this.rows ? [by > 0 ? 0 : this.cols - 1, y + by] : null
  }

  /** The far end of the run of cells of one kind, within its row. */
  private runEdge(p: Pos, by: 1 | -1, big: boolean): Pos {
    const kind = this.kind(p, big)
    for (let next = this.step(p, by); next && next[1] === p[1] && this.kind(next, big) === kind; next = this.step(p, by)) p = next
    return p
  }

  /** The first cell from `p` on that is not blank; the end of the grid when there is none. */
  private skipBlanks(p: Pos, by: 1 | -1): Pos {
    for (let next: Pos | null = p; next; next = this.step(p, by)) {
      p = next
      if (this.kind(p, false) !== 'blank') break
    }
    return p
  }
}

const isText = (char: string): boolean => char.trim() !== '' && char !== '\0'
