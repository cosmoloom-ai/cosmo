import { logWarn } from '../store/log'
import { reason } from '../util/paths'
import type { ViewMessage } from '../vt/view'

/** Output a viewer may fall behind by. Past it the rest is left out, and it gets the screen as it is once it caught up. */
const MAX_BEHIND = 4 << 20

type Queued = Exclude<ViewMessage, { kind: 'output' }> | { kind: 'output'; seq: number; parts: Uint8Array[] }

/**
 * Someone a terminal is shown to: a window, or the app at the other end of the background core's connection. It gets one batch of
 * output at a time and the next when it has read that, so a fast reader sees everything at once and a slow one gets larger batches.
 */
export class Viewer {
  /** It is to get the whole screen next. */
  needsScreen = true
  private queue: Queued[] = []
  private waiting = 0
  /** The output that is on its way. */
  private sent: number | null = null
  private behind = false

  constructor(
    private readonly send: (message: ViewMessage) => void,
    private readonly terminal: { needScreen(): void; remove(viewer: Viewer): void }
  ) {}

  /** The viewer has read the output (or the screen) up to `seq`. */
  ack(seq: number): void {
    if (this.sent === null || seq < this.sent) return
    this.sent = null
    if (this.behind) {
      this.behind = false
      this.needsScreen = true
      this.terminal.needScreen()
    } else this.flush()
  }

  /** It is shown there no longer. */
  detach(): void {
    this.queue = []
    this.terminal.remove(this)
  }

  /** The screen as it is now, with everything that came before it. */
  screen(message: Extract<ViewMessage, { kind: 'screen' }>): void {
    this.needsScreen = this.behind = false
    this.queue = [message]
    this.waiting = 0
    this.flush()
  }

  output(bytes: Uint8Array, seq: number): void {
    if (this.needsScreen || this.behind) return
    this.waiting += bytes.length
    if (this.waiting > MAX_BEHIND) {
      this.behind = true
      this.queue = []
      this.waiting = 0
      return
    }
    const last = this.queue.at(-1)
    if (last?.kind === 'output') {
      last.parts.push(bytes)
      last.seq = seq
    } else this.queue.push({ kind: 'output', seq, parts: [bytes] })
    this.flush()
  }

  /** A new size or the end, in its place in the output. */
  tell(message: Extract<ViewMessage, { kind: 'size' | 'exit' }>): void {
    // The screen it gets says so too.
    if (this.needsScreen || this.behind) return
    this.queue.push(message)
    this.flush()
  }

  private flush(): void {
    if (this.sent !== null) return
    const { queue } = this
    this.queue = []
    this.waiting = 0
    for (const message of queue) if (message.kind === 'output' || message.kind === 'screen') this.sent = message.seq
    try {
      for (const message of queue) this.send(message.kind === 'output' ? { kind: 'output', seq: message.seq, data: joined(message.parts) } : message)
    } catch (e) {
      // Its window is gone.
      logWarn(`a terminal is shown no longer: ${reason(e)}`)
      this.detach()
    }
  }
}

const joined = (parts: Uint8Array[]): Uint8Array => (parts.length === 1 ? parts[0]! : Buffer.concat(parts))
