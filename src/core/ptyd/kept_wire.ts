import { Wire, type Side } from '../wire/wire'
import type { Line } from './kept'
import type { Told } from './messages'

/**
 * A wire whose program runs in the background core. The core counts the lines and keeps them until they are saved. It sends this app's own
 * back, too, so that both count alike: one that did not come back was lost with a connection and is sent again.
 *
 * That also joins a new app to a conversation under way. What it wants to say while it still reads what was said may have been said by the
 * app before it. It waits, and only what the lines do not show is sent then.
 */
export class KeptWire extends Wire {
  pid: number | null = null
  readonly kept = true
  /** Every line there was has been read. */
  private current = false

  constructor(
    private readonly line: Line,
    readonly channel: number,
    readonly key: string,
    number: number,
    /** Sent, or to be sent, and not back yet. */
    private readonly waiting: string[] = []
  ) {
    super()
    this.number = number
  }

  override get unsure(): readonly string[] {
    return this.waiting
  }

  send(text: string): void {
    if (this.exited !== null) return
    this.waiting.push(text)
    if (this.current) this.put(text)
  }

  saved(number: number): void {
    this.line.order({ op: 'saved', channel: this.channel, number })
  }

  kill(): Promise<void> {
    this.line.order({ op: 'kill', key: this.key })
    return Promise.resolve()
  }

  forget(): void {
    this.line.order({ op: 'forget', key: this.key })
    this.line.leave(this.channel)
  }

  detach(): void {
    this.line.order({ op: 'detach', channel: this.channel })
    this.line.leave(this.channel)
  }

  /** Follow it on a new connection. */
  follow(): void {
    this.current = false
    this.line.order({ op: 'resume', channel: this.channel, key: this.key, number: this.number })
  }

  /** The connection is gone; `follow` comes with the next one. */
  dropped(): void {
    this.current = false
    this.emit('gap')
  }

  hear(told: Extract<Told, { channel: number }>): void {
    switch (told.op) {
      case 'current':
        this.current = true
        for (const text of this.waiting) this.put(text)
        return
      case 'exit':
        this.said = told.said ?? ''
        return this.ended(told.success)
      case 'gone':
        return this.lose()
    }
  }

  output(bytes: Buffer, number: number): void {
    const [side, text] = [String.fromCharCode(bytes[0]!) as Side, bytes.toString('utf8', 1)]
    // Sent twice when the connection came back meanwhile.
    if (side !== '~' && number <= this.number) return
    this.number = number
    const own = side === '>' ? this.waiting.indexOf(text) : -1
    if (own >= 0) this.waiting.splice(own, 1)
    else this.emit('line', { side, text })
  }

  lose(): void {
    if (this.exited !== null) return
    this.lost = true
    this.ended(false)
  }

  private put(text: string): void {
    this.line.input(this.channel, Buffer.from(text))
  }
}
