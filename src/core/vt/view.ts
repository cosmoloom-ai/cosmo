import type { IBufferNamespace, IDisposable, IMarker, IModes, IParser, IUnicodeHandling } from '@xterm/headless'
import { ImageStream, sequence } from '../inline_images'
import { fixEmulator } from './fixes'
import { Keyboard } from './keyboard'
import { KittyImages } from './kitty'
import { useCharWidths } from './widths'

/** What a session sends to whoever shows it (`TermSession.attach`), in the order things happened. */
export type ViewMessage =
  /** The terminal as it is: always first, and again after the viewer fell too far behind. It replaces everything before. */
  | { kind: 'screen'; seq: number; cols: number; rows: number; data: Uint8Array }
  /** Output, to be written into the terminal. `seq` counts the bytes of the session's output up to its end. */
  | { kind: 'output'; seq: number; data: Uint8Array }
  | { kind: 'size'; cols: number; rows: number }
  | { kind: 'exit'; success: boolean }

/** An xterm terminal, in a window or headless. */
export interface ViewTerminal {
  readonly cols: number
  readonly rows: number
  readonly parser: IParser
  readonly modes: IModes
  readonly buffer: IBufferNamespace
  readonly unicode: IUnicodeHandling
  registerMarker(offset?: number): IMarker | undefined
  write(data: string | Uint8Array, done?: () => void): void
  resize(cols: number, rows: number): void
  onData(listener: (data: string) => void): IDisposable
  onBinary(listener: (data: string) => void): IDisposable
}

export interface ViewOptions {
  /** Kitty graphics are kept for drawing (Sixel and iTerm2 images are the image addon's). */
  images: boolean
  /** A character in pixels. */
  cellSize(): readonly [number, number]
  /** What the program is to get: typed text, pastes, mouse and focus reports. `binary`: one byte for each character. */
  input(data: string, binary: boolean): void
  /** `view.images` has something else to draw. */
  imagesChanged(): void
}

/** The parts of xterm's inside a view needs. */
interface Internals {
  readonly coreService: { onUserInput(listener: () => void): IDisposable }
  readonly _inputHandler: { parse(data: string): void }
}

const FOCUS = new Set(['\x1b[I', '\x1b[O'])

/**
 * Makes an xterm terminal show a session as the core understands it: the same columns for every character, Kitty graphics,
 * keyboard modes, sizes in step with the output. No Node here: this is for the window. Make it after the addons are loaded.
 */
export class TerminalView {
  /** Keys as the program wants them: `keyboard.encode(…)`. */
  readonly keyboard: Keyboard
  readonly images: KittyImages | null
  private readonly stream = new ImageStream()

  constructor(
    private readonly terminal: ViewTerminal,
    { images, cellSize, input, imagesChanged }: ViewOptions
  ) {
    const core = (terminal as unknown as { _core: Internals })._core
    useCharWidths(terminal)
    fixEmulator(terminal)
    this.keyboard = new Keyboard(terminal)
    this.images = !images
      ? null
      : new KittyImages({
          terminal,
          cellSize,
          reply: () => {},
          moveCursor: (rows, column) => core._inputHandler.parse('\x1bD'.repeat(rows) + `\x1b[${column + 1}G`),
          changed: imagesChanged
        })
    terminal.parser.registerCsiHandler({ final: 'J' }, ([what]) => {
      if (what === 2) this.images?.clearScreen()
      return false
    })
    terminal.parser.registerEscHandler({ final: 'c' }, () => {
      this.images?.clear()
      return false
    })
    // xterm answers a program's questions like input. The core answered them already: only what the user did goes on.
    let typed = false
    core.coreService.onUserInput(() => (typed = true))
    terminal.onData((data) => {
      if (typed || FOCUS.has(data)) input(data, false)
      typed = false
    })
    terminal.onBinary((data) => input(data, true))
  }

  /** Show a message. `done` is called when it has been read: then `viewer.ack(message.seq)` asks for more. */
  show(message: ViewMessage, done?: () => void): void {
    const { terminal } = this
    switch (message.kind) {
      case 'screen':
        // Synchronized output, which the screen itself ends: nobody sees it half built.
        terminal.write('\x1bc\x1b[?2026h', () => terminal.resize(message.cols, message.rows))
        return this.write(message.data, done)
      case 'output':
        return this.write(message.data, done)
      case 'size':
        // In its place in the output: what follows was written for this size.
        return terminal.write('', () => {
          terminal.resize(message.cols, message.rows)
          done?.()
        })
      case 'exit':
        return terminal.write('', done)
    }
  }

  private write(bytes: Uint8Array, done?: () => void): void {
    const { terminal, images } = this
    if (!images) return terminal.write(bytes, done)
    this.stream.feed(
      bytes,
      (part) => terminal.write(part),
      (protocol, body) => (protocol === 'kitty' ? terminal.write('', () => images.command(body)) : terminal.write(sequence(body)))
    )
    if (done) terminal.write('', done)
  }
}
