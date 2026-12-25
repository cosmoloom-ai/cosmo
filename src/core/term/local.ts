import { ImageRelay } from '../inline_images/relay'
import { chosenOptions, RESET_INPUT_MODES, type VtOptions } from '../vt'
import type { Command } from './command'
import { Pty } from './pty'
import { type Edit, Terminal } from './terminal'

/**
 * What follows the history a new terminal starts with: the modes, the text style and the reports of the program that left it are over,
 * and the new one starts on a line of its own.
 */
const HISTORY_ENDS = `${RESET_INPUT_MODES}${['2;', '7;', '9;4', '7501;state=clear'].map((report) => `\x1b]${report}\x1b\\`).join('')}\r\n`

export interface Start {
  cols: number
  rows: number
  /** What the terminal shows before its program says something: what an earlier one showed last (`snapshot`). */
  history?: Uint8Array | null
  options?: VtOptions
}

/** A terminal whose program runs in this process. */
export class LocalTerminal extends Terminal {
  private readonly pty: Pty
  private readonly images: ImageRelay | null
  private held = false
  /** An image is being read from its file; what follows comes after it. */
  private fetching = false

  constructor(command: Command, { cols, rows, history, options = chosenOptions() }: Start) {
    super(cols, rows, options)
    this.images = options.images ? new ImageRelay() : null
    this.pty = new Pty(command, cols, rows, { output: (bytes) => this.output(bytes), exit: (success) => this.ended(success) }, !!history?.length)
    if (history?.length) this.emulation.restore(cols, rows, this.look.cellSize(), Buffer.concat([history, Buffer.from(HISTORY_ENDS)]))
  }

  get pid(): number {
    return this.pty.pid
  }

  write(bytes: Uint8Array): void {
    this.pty.write(bytes)
  }

  resize(cols: number, rows: number, cellWidth: number, cellHeight: number): void {
    this.sized(cols, rows, cellWidth, cellHeight)
    this.pty.resize(cols, rows)
  }

  edit(what: Edit): void {
    this.inTurn(() => {
      const bytes = what === 'reset' ? RESET_INPUT_MODES : this.vt.clearSequence()
      if (bytes) this.add(Buffer.from(bytes))
    })
  }

  kill(): Promise<void> {
    return this.pty.kill()
  }

  forget(): void {
    void this.kill()
    this.close()
  }

  protected reply(text: string): void {
    this.pty.write(Buffer.from(text))
  }

  protected override hold(on: boolean): void {
    this.held = on
    this.flow()
  }

  private flow(): void {
    this.pty.pause(this.held || this.fetching)
  }

  private output(bytes: Uint8Array): void {
    const shown = this.images?.relay(bytes) ?? bytes
    if (shown instanceof Uint8Array) return this.push(shown)
    this.fetching = true
    this.flow()
    void shown.then((read) => {
      this.push(read)
      this.fetching = false
      this.flow()
    })
  }
}
