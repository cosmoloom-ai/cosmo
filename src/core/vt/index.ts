import * as termSettings from '../term_settings'
import { Emitter } from '../util/emitter'
import { Answers } from './answers'
import type { VtEvents } from './events'
import type { ProgramState } from './events'
import { Graphics } from './graphics'
import { rowsText, screenLines } from './history'
import { encodePaste, Keyboard, type Mods } from './keyboard'
import { Reports } from './reports'
import { writeSnapshot } from './snapshot'
import type { Theme } from './theme'
import { createEmulator, type Emulator, parse, type Screen } from './xterm'

export type { ClipboardWrite, CommandMark, ProgramState, TerminalNotification, VtEvents } from './events'
export type { Mods } from './keyboard'
export { appTheme, contrast, type Rgb, setAppTheme, Theme } from './theme'

export interface VtOptions {
  /** Inline images: Kitty graphics, Sixel and iTerm2 files. */
  images: boolean
  /** Lines of history. */
  scrollback: number
}

/** What the user chose for new terminals. */
export function chosenOptions(): VtOptions {
  const { inline_images, scrollback_lines } = termSettings.get()
  return { images: inline_images, scrollback: scrollback_lines }
}

/**
 * Every mode a program can leave behind, back to what a shell expects: synchronized output, kitty and other keyboard
 * protocols (on both screens), the alternate screen (keeping the cursor), where it writes and in which letters, mouse and focus
 * reports, bracketed paste, size and colour reports, the cursor's look and the text style.
 */
const KEYS_OFF = '\x1b[<99u\x1b[=0u'
/** The whole screen, line after line, in plain letters: what a file that is no text leaves is mostly line drawing in place of letters. */
const WRITES_PLAINLY = '\x1b7\x1b[?6l\x1b[r\x1b8\x0f\x1b(B\x1b)B\x1b[4l\x1b[?7h'
export const RESET_INPUT_MODES =
  `\x1b[?2026l${KEYS_OFF}\x1b7\x1b[?1049l${WRITES_PLAINLY}` +
  [9, 1000, 1002, 1003, 1006, 1016, 1005, 1015, 1004, 2004, 2031, 2048, 1, 66].map((mode) => `\x1b[?${mode}l`).join('') +
  `\x1b[?25h\x1b[0 q${KEYS_OFF}\x1b[>4m\x1b[0m\x1b7`

/** A terminal's screen and state without a window: what programs wrote, as text and as bytes that bring another one here. */
export class Vt extends Emitter<VtEvents> {
  private readonly emulator: Emulator
  private readonly keyboard: Keyboard
  private readonly reports: Reports
  private readonly answers: Answers
  private readonly graphics: Graphics | null
  private name = ''
  private lines: string[] | null = null

  constructor(cols: number, rows: number, options: VtOptions = chosenOptions()) {
    super()
    this.emulator = createEmulator(Math.max(cols, 2), Math.max(rows, 1), options.scrollback)
    const { terminal } = this.emulator
    terminal.onData((text) => this.emit('reply', text))
    terminal.onBell(() => this.emit('bell'))
    terminal.onTitleChange((title) => {
      if (title === this.name) return
      this.name = title
      this.emit('title', title)
    })
    this.keyboard = new Keyboard(terminal)
    this.reports = new Reports(terminal, this)
    this.answers = new Answers(terminal, this, this.keyboard, options.images)
    this.graphics = options.images ? new Graphics(this.emulator, this, () => this.answers.cellSize) : null
  }

  private get screen(): Screen {
    return this.emulator.core.buffers.active
  }

  /** Columns and rows. */
  size(): [number, number] {
    const { cols, rows } = this.emulator.terminal
    return [cols, rows]
  }

  /** Read program output. */
  write(output: Uint8Array | string): void {
    this.lines = null
    const bytes = typeof output === 'string' ? Buffer.from(output) : output
    if (this.graphics) this.graphics.write(bytes)
    else parse(this.emulator, bytes)
  }

  /** Change the grid (text reflows). A cell's size in pixels answers programs that ask; 0: not known. */
  resize(cols: number, rows: number, cellWidth: number, cellHeight: number): void {
    const [width, height] = [Math.max(cols, 2), Math.max(rows, 1)]
    const { terminal } = this.emulator
    const [w, h] = this.answers.cellSize
    const sameGrid = width === terminal.cols && height === terminal.rows
    if (sameGrid && w === cellWidth && h === cellHeight) return
    this.lines = null
    if (!sameGrid) terminal.resize(width, height)
    this.answers.resized(cellWidth, cellHeight)
  }

  cellSize(): readonly [number, number] {
    return this.answers.cellSize
  }

  /** The window title, empty until the program sets one. */
  title(): string {
    return this.name
  }

  programStatus(): ProgramState | null {
    return this.reports.status
  }

  /** The last progress report (`4;1;50`), empty while there is none. */
  progress(): string {
    return this.reports.progress
  }

  /** The folder the shell reported last, when it is one on this computer. */
  pwd(): string | null {
    return this.reports.pwd()
  }

  theme(): Theme {
    return this.answers.getTheme()
  }

  setTheme(theme: Theme): void {
    this.answers.setTheme(theme)
  }

  appCursor(): boolean {
    return this.keyboard.modes.appCursor
  }

  bracketedPaste(): boolean {
    return this.emulator.terminal.modes.bracketedPasteMode
  }

  altScreen(): boolean {
    return this.emulator.terminal.buffer.active.type === 'alternate'
  }

  /** The program is in the middle of drawing (synchronized output): the screen is half done. */
  drawing(): boolean {
    return this.emulator.core.coreService.decPrivateModes.synchronizedOutput
  }

  /** The bytes of a key press in the program's current keyboard modes. */
  encodeKey(key: string, text: string | null, mods: Mods): Buffer {
    const optionTypes = process.platform === 'darwin' && !termSettings.optionAsAlt()
    return Buffer.from(this.keyboard.encode(key, text, mods, optionTypes))
  }

  encodePaste(text: string): Buffer {
    return Buffer.from(encodePaste(text, this.bracketedPaste()))
  }

  /** The screen (what the program drew last) as lines, without blanks and empty lines at the ends. */
  activeLines(): readonly string[] {
    return (this.lines ??= screenLines(this.screen))
  }

  /** Rows of the history and the screen together. */
  screenRows(): number {
    return this.screen.lines.length
  }

  /** The cursor's column and its row from the top of the history. */
  cursorScreen(): [number, number] {
    const { x, y, ybase } = this.screen
    return [Math.min(x, this.emulator.terminal.cols - 1), ybase + y]
  }

  /** Rows from the top of the history, with their styles (`ansi`), rows the terminal wrapped joined (`unwrap`). */
  rowsText(from: number, to: number, ansi: boolean, unwrap: boolean): string {
    return rowsText(this.emulator, this.screen, from, to, ansi, unwrap)
  }

  /** History and screen as plain text, wrapped rows joined. */
  historyText(): string {
    return this.rowsText(0, this.screenRows() - 1, false, true)
  }

  /** The bytes that bring a fresh terminal of this size here: text, styles, images, cursor, modes, title, reports. */
  snapshot(): Buffer {
    const parts = this.snapshotParts()
    for (;;) {
      const part = parts.next()
      if (part.done) return part.value
    }
  }

  /** `snapshot` a part at a time, for a long history. Nothing may be written meanwhile. */
  snapshotParts(): Generator<void, Buffer> {
    const title = /\p{Cc}/u.test(this.name) ? '' : this.name
    return writeSnapshot(this.emulator, {
      before: this.keyboard.restoreModes() + this.answers.restore() + (this.graphics?.restore() ?? ''),
      screen: (type) => this.keyboard.restore(type),
      after: (title ? `\x1b]2;${title}\x1b\\` : '') + this.reports.restore() + (this.drawing() ? '\x1b[?2026h' : '\x1b[?2026l'),
      images: (type) => this.graphics?.placed(type) ?? new Map()
    })
  }

  /**
   * What clears history and screen except the line the cursor is on (with the rows it wrapped from), which moves to the top.
   * null in a full-screen program.
   */
  clearSequence(): string | null {
    if (this.altScreen()) return null
    const { lines, ybase, y } = this.screen
    let start = y
    while (start > 0 && lines.get(ybase + start)?.isWrapped) start--
    return `${start ? `\x1b[${start}S\x1b[${start}A` : ''}\x1b[3J`
  }

  dispose(): void {
    this.removeAllListeners()
    this.emulator.terminal.dispose()
  }
}
