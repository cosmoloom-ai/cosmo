import { type Edit, Terminal } from '../term/terminal'
import type { Cell, Order, Told } from './messages'

/** The connection a kept terminal speaks through. What is sent while it is down goes when it is back. */
export interface Line {
  order(order: Order): void
  input(channel: number, bytes: Uint8Array): void
  /** The output up to `seq` was read. */
  ack(channel: number, seq: number): void
  /** Nobody follows this channel any more. */
  leave(channel: number): void
}

/**
 * A terminal whose program runs in the background core. The core's emulator answers the program and says what this one shows: it gets
 * the terminal as it is, then the same output, sizes and edits in the same order.
 */
export class KeptTerminal extends Terminal {
  pid: number | null = null
  private asked: { cols: number; rows: number; cell: Cell } | null = null

  constructor(
    private readonly line: Line,
    readonly channel: number,
    readonly key: string,
    cols: number,
    rows: number
  ) {
    super(cols, rows)
    this.awaitState()
  }

  write(bytes: Uint8Array): void {
    this.line.input(this.channel, bytes)
  }

  resize(cols: number, rows: number, cellWidth: number, cellHeight: number): void {
    if (this.asked && [this.asked.cols, this.asked.rows, ...this.asked.cell].join() === [cols, rows, cellWidth, cellHeight].join()) return
    this.asked = { cols, rows, cell: [cellWidth, cellHeight] }
    this.sendSize()
  }

  edit(what: Edit): void {
    this.line.order({ op: 'edit', channel: this.channel, what })
  }

  kill(): Promise<void> {
    this.line.order({ op: 'kill', key: this.key })
    return Promise.resolve()
  }

  forget(): void {
    this.line.order({ op: 'forget', key: this.key })
    this.leave()
  }

  override detach(): void {
    this.line.order({ op: 'detach', channel: this.channel })
    this.leave()
  }

  /** Follow it on a new connection, with the size it was given last. */
  follow(): void {
    this.line.order({ op: 'attach', channel: this.channel, key: this.key })
    this.sendSize()
  }

  /** The core said something about it. */
  hear(told: Extract<Told, { channel: number }>, bytes: Uint8Array): void {
    switch (told.op) {
      case 'screen':
        this.restore({ ...told, data: bytes })
        return this.askForMore(told.seq)
      case 'size':
        return this.sized(told.cols, told.rows, ...told.cell)
      case 'exit':
        return this.ended(told.success)
      case 'gone':
        return this.lose()
    }
  }

  output(bytes: Uint8Array, seq: number): void {
    this.push(bytes)
    this.askForMore(seq)
  }

  /** The core went away, and its program with it. */
  lose(): void {
    if (this.exited !== null) return
    this.lost = true
    this.arrived()
    this.ended(false)
  }

  /** Its program has its answers from the core already. */
  protected reply(): void {}

  /** Once everything up to here was read. */
  private askForMore(seq: number): void {
    this.inTurn(() => this.line.ack(this.channel, seq))
  }

  private sendSize(): void {
    if (this.asked) this.line.order({ op: 'resize', channel: this.channel, ...this.asked })
  }

  private leave(): void {
    this.line.leave(this.channel)
    this.close()
  }
}
