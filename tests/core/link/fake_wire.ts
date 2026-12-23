import { Link, type SavedLink } from '../../../src/core/link/link'
import type { Protocol } from '../../../src/core/providers'
import { Chat } from '../../../src/core/session/chat'
import type { Json } from '../../../src/core/session/json'
import type { Signal } from '../../../src/core/session/types'
import { Wire } from '../../../src/core/wire/wire'

/** A wire with the test at its other end. */
export class FakeWire extends Wire {
  readonly pid = 1
  readonly kept = false
  /** What Cosmo said and the test has not looked at. */
  private sent: Json[] = []

  send(text: string): void {
    this.number++
    this.sent.push(JSON.parse(text) as Json)
  }

  saved(): void {}
  kill(): Promise<void> {
    this.end(false)
    return Promise.resolve()
  }
  forget(): void {}
  detach(): void {}

  /** The agent says these messages. */
  says(...messages: object[]): void {
    for (const message of messages) {
      this.number++
      this.emit('line', { side: '<', text: JSON.stringify(message) })
    }
  }

  end(success: boolean): void {
    this.ended(success)
  }

  /** The next message Cosmo sent. */
  next(): Record<string, any> {
    const message = this.sent.shift()
    if (!message) throw new Error('Cosmo said nothing')
    return message
  }

  get isQuiet(): boolean {
    return this.sent.length === 0
  }
}

export interface Talk {
  wire: FakeWire
  link: Link
  chat: Chat
  signals: Signal[]
}

export function talk(protocol: Protocol, saved: SavedLink | null = null, chat = new Chat()): Talk {
  const wire = new FakeWire()
  const link = new Link(protocol, wire, saved)
  const signals: Signal[] = []
  link.start((ops, more) => {
    chat.apply(ops)
    signals.push(...more)
  })
  return { wire, link, chat, signals }
}
