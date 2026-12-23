import { type Edit, Terminal } from '../../../src/core/term/terminal'
import type { Viewer } from '../../../src/core/term/viewer'
import { Vt } from '../../../src/core/vt'
import type { ViewMessage } from '../../../src/core/vt/view'

const OPTIONS = { images: true, scrollback: 10_000 }

/** A terminal whose program is the test. */
export class Fed extends Terminal {
  readonly pid = 1
  /** What the program got. */
  got = ''
  held: boolean[] = []

  constructor(cols = 40, rows = 5) {
    super(cols, rows, OPTIONS)
  }

  print(text: string): void {
    this.push(Buffer.from(text))
  }
  end(): void {
    this.ended(true)
  }
  write(bytes: Uint8Array): void {
    this.got += Buffer.from(bytes).toString()
  }
  resize(cols: number, rows: number, cellWidth = 8, cellHeight = 16): void {
    this.sized(cols, rows, cellWidth, cellHeight)
  }
  edit(_what: Edit): void {}
  kill = (): Promise<void> => Promise.resolve()
  forget = (): void => this.close()
  protected reply(text: string): void {
    this.got += text
  }
  protected override hold(on: boolean): void {
    this.held.push(on)
  }
  /** Its emulator is packed away. */
  get packed(): boolean {
    return !this.emulation.ready
  }
}

/** Resolves when all that waits was done. */
export async function settled(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** A window: what it got, and a terminal that shows it. It reads when told to. */
export class Window {
  readonly got: ViewMessage[] = []
  readonly vt = new Vt(40, 5, OPTIONS)
  viewer: Viewer
  private read = 0

  constructor(terminal: Terminal, private readonly eager = true) {
    this.viewer = terminal.attach((message) => {
      this.got.push(message)
      if (this.eager) queueMicrotask(() => this.readAll())
    })
  }

  readAll(): void {
    while (this.read < this.got.length) {
      const message = this.got[this.read++]!
      if (message.kind === 'screen') {
        this.vt.write('\x1bc')
        this.vt.resize(message.cols, message.rows, 0, 0)
      }
      if (message.kind === 'size') this.vt.resize(message.cols, message.rows, 0, 0)
      if (message.kind === 'screen' || message.kind === 'output') {
        this.vt.write(message.data)
        this.viewer.ack(message.seq)
      }
    }
  }
  get kinds(): string[] {
    return this.got.map((message) => message.kind)
  }
}
