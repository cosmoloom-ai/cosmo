import { Bytes } from './bytes'
import { type Attributes, BG, CELL, CODE_MASK, COLOR_MODE, COMBINED, showsStyle, WIDTH_SHIFT } from './cells'
import { Pen } from './pen'
import type { Emulator, Line, Screen } from './xterm'

/** Something to put back at a place in the text: an image. */
export interface Embedded {
  column: number
  sequence: Uint8Array | string
}

/** What a snapshot holds besides xterm's own state. */
export interface Extras {
  /** Before the text: modes and colours. */
  before: string
  /** After the main screen's text, and after the alternate screen was entered. */
  screen(type: 'normal' | 'alternate'): string
  /** After everything: title, reports. */
  after: string
  /** By row, from the top of the history. */
  images(type: 'normal' | 'alternate'): Map<number, Embedded[]>
}

/** Rows written between two pauses. */
const ROWS_PER_STEP = 200

const empty = (line: Line, x: number): boolean => !(line._data[x * CELL]! & (CODE_MASK | COMBINED))

/** Nothing to see but a background. Half a wide character that was written over keeps its style, and shows it. */
const blank = (line: Line, x: number): boolean => empty(line, x) && !line._data[x * CELL + 1]

const width = (line: Line, x: number): number => line._data[x * CELL]! >>> WIDTH_SHIFT

/** Columns up to the last one that holds a character or shows a style. */
function usedColumns(line: Line, cols: number): number {
  let used = Math.min(line.length, cols)
  while (used > 0 && empty(line, used - 1) && !showsStyle(line, used - 1)) used--
  return used
}

class RowWriter {
  readonly pen: Pen

  constructor(
    readonly out: Bytes,
    emulator: Emulator
  ) {
    this.pen = new Pen(
      (text) => out.text(text),
      (id) => emulator.core._oscLinkService.getLinkData(id)
    )
  }

  cell(line: Line, x: number): void {
    const content = line._data[x * CELL]!
    this.pen.set(line._data[x * CELL + 1]!, line._data[x * CELL + 2]!, line._extendedAttrs[x])
    if (content & COMBINED) this.out.text(line._combined[x]!)
    else this.out.char(content & CODE_MASK || 32)
  }

  /** Columns `from` to `to`; empty cells are passed over, or erased in their background's colour. */
  cells(line: Line, from: number, to: number): void {
    for (let x = from; x < to; ) {
      if (!blank(line, x)) {
        this.cell(line, x)
        x += Math.max(width(line, x), 1)
        continue
      }
      const start = x
      const bg = line._data[x * CELL + 2]!
      while (x < to && blank(line, x) && line._data[x * CELL + 2] === bg) x++
      if (bg & COLOR_MODE) {
        this.pen.set(0, bg & ~BG.extended, undefined)
        this.out.text(`\x1b[${x - start}X`)
      }
      this.out.text(`\x1b[${x - start}C`)
    }
  }

  /** A row whose text goes on in `next`: filled to the edge, then one character that wraps, which `next` writes over. */
  wrapping(line: Line, next: Line, cols: number): void {
    const last = cols - 1
    this.cells(line, 0, last)
    if (empty(line, last) && width(next, 0) === 2) {
      // The last column stayed empty because a wide character did not fit: it took that character's style.
      this.pen.set(line._data[last * CELL + 1]!, line._data[last * CELL + 2]!, line._extendedAttrs[last])
      this.out.char(0x3000)
      this.pen.reset()
      this.out.text('\x1b[K\r')
      return
    }
    if (width(line, last) > 0) this.cell(line, last)
    // Without a style: the new row is filled with the pen's background.
    this.pen.reset()
    this.out.text(' \r')
  }
}

/** Every row of a screen with its history, a part per step. */
function* writeRows(rows: RowWriter, screen: Screen, cols: number, images: Map<number, Embedded[]>): Generator<void> {
  const { out, pen } = rows
  let last = screen.lines.length - 1
  // Nothing to write for the empty rows at the end, but the screen must be as far down as it was.
  const floor = screen.ybase + screen.y
  while (last > floor && !screen.lines.get(last)!.isWrapped && usedColumns(screen.lines.get(last)!, cols) === 0 && !images.has(last)) last--
  for (let y = 0; y <= last; y++) {
    const line = screen.lines.get(y)!
    const next = y < last ? screen.lines.get(y + 1)! : null
    const wraps = next?.isWrapped ?? false
    for (const { column, sequence } of images.get(y) ?? []) {
      pen.reset()
      out.text(`\x1b7\r${column ? `\x1b[${column}C` : ''}`)
      if (typeof sequence === 'string') out.text(sequence)
      else out.bytes(sequence)
      out.text('\x1b8')
    }
    if (wraps) rows.wrapping(line, next!, cols)
    else {
      rows.cells(line, 0, usedColumns(line, cols))
      // A line feed too fills the new row with the pen's background.
      pen.reset()
      if (next) out.text('\r\n')
    }
    if ((y + 1) % ROWS_PER_STEP === 0) yield
  }
  // Rows of the screen below the last one written.
  const missing = screen.lines.length - 1 - last
  if (missing > 0) out.text('\r\n'.repeat(missing))
}

const place = (x: number, y: number): string => `\x1b[${y + 1};${x + 1}H`

/** The cursor of a screen, its pen, and the ones saved with `ESC 7`. */
function writeCursor(rows: RowWriter, emulator: Emulator, screen: Screen, pen: Attributes | null, origin: boolean): void {
  const { out } = rows
  const { cols } = emulator.terminal
  if (screen.savedX || screen.savedY || screen.savedCurAttrData.fg || screen.savedCurAttrData.bg) {
    // Never moved below the margins' top by origin mode: it is still off here.
    rows.pen.set(screen.savedCurAttrData.fg, screen.savedCurAttrData.bg, screen.savedCurAttrData.extended)
    // It is saved as a row of the history.
    out.text(`${place(screen.savedX, Math.max(screen.savedY - screen.ybase, 0))}\x1b7`)
  }
  if (origin) out.text('\x1b[?6h')
  const row = screen.y - (origin ? screen.scrollTop : 0)
  if (screen.x < cols) out.text(place(screen.x, row))
  else {
    // After the last column: the next character wraps, but the cursor still shows on it. Only writing there again does it.
    const line = screen.lines.get(screen.ybase + screen.y)!
    const x = width(line, cols - 1) === 0 ? cols - 2 : cols - 1
    out.text(place(x, row))
    if (blank(line, x)) out.text(' ')
    else rows.cell(line, x)
  }
  if (pen) rows.pen.leave(pen)
}

function margins(screen: Screen, rows: number): string {
  return screen.scrollTop > 0 || screen.scrollBottom < rows - 1 ? `\x1b[${screen.scrollTop + 1};${screen.scrollBottom + 1}r` : ''
}

/** Tab stops, when they are not every eight columns. */
function tabStops(screen: Screen, cols: number): string {
  const stops = Object.keys(screen.tabs).map(Number).filter((x) => screen.tabs[x] && x < cols)
  if (stops.every((x) => x % 8 === 0) && stops.length === Math.ceil(cols / 8)) return ''
  return `\x1b[3g${stops.map((x) => `\x1b[1;${x + 1}H\x1bH`).join('')}`
}

const MOUSE: Record<string, number> = { x10: 9, vt200: 1000, drag: 1002, any: 1003 }
const CURSORS: Record<string, number> = { block: 1, underline: 3, bar: 5 }

function modes({ terminal, core }: Emulator): string {
  const m = terminal.modes
  const on: number[] = []
  if (m.applicationCursorKeysMode) on.push(1)
  if (m.applicationKeypadMode) on.push(66)
  if (m.bracketedPasteMode) on.push(2004)
  if (m.sendFocusMode) on.push(1004)
  if (m.reverseWraparoundMode) on.push(45)
  if (MOUSE[m.mouseTrackingMode]) on.push(MOUSE[m.mouseTrackingMode]!)
  const encoding = core.coreMouseService.activeEncoding
  if (encoding === 'SGR') on.push(1006)
  if (encoding === 'SGR_PIXELS') on.push(1016)
  let out = on.map((mode) => `\x1b[?${mode}h`).join('')
  if (m.insertMode) out += '\x1b[4h'
  if (!m.wraparoundMode) out += '\x1b[?7l'
  if (core.coreService.isCursorHidden) out += '\x1b[?25l'
  const { cursorStyle, cursorBlink } = core.coreService.decPrivateModes
  if (cursorStyle && CURSORS[cursorStyle]) out += `\x1b[${CURSORS[cursorStyle]! + (cursorBlink ? 0 : 1)} q`
  // The line-drawing characters, left on.
  const { glevel, _charsets: sets } = core._charsetService
  for (const g of [0, 1]) if (sets[g]?.q === '\u2500') out += `\x1b${'()'[g]}0`
  return glevel === 1 ? `${out}\x0e` : out
}

/**
 * The bytes that bring a fresh terminal of the same size to this one's state: history and screens with styles and links,
 * cursors, margins, tab stops, modes. Yields between parts, so that a long history can be written without holding up
 * everything else; the terminal must not change meanwhile.
 */
export function* writeSnapshot(emulator: Emulator, extras: Extras): Generator<void, Buffer> {
  const { cols, rows } = emulator.terminal
  const { normal, alt, active } = emulator.core.buffers
  const out = new Bytes()
  const writer = new RowWriter(out, emulator)
  const alternate = active === alt
  const pen = emulator.core._inputHandler._curAttrData
  const origin = emulator.terminal.modes.originMode
  out.text(extras.before)
  yield* writeRows(writer, normal, cols, extras.images('normal'))
  out.text(tabStops(normal, cols) + extras.screen('normal') + margins(normal, rows))
  writeCursor(writer, emulator, normal, alternate ? null : pen, origin && !alternate)
  if (alternate) {
    writer.pen.reset()
    // 1049 would save the cursor again, over the one the program saved.
    out.text('\x1b[?1047h\x1b[H')
    yield* writeRows(writer, alt, cols, extras.images('alternate'))
    out.text(extras.screen('alternate') + margins(alt, rows))
    writeCursor(writer, emulator, alt, pen, origin)
  }
  out.text(modes(emulator) + extras.after)
  return out.take()
}
