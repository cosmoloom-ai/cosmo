import type { Socket } from 'node:net'

/**
 * What goes over the connection between the app and the background core: frames of
 *
 *     length of the rest (u32) | kind (u8) | number (u32) | seq (f64) | bytes      (little endian)
 *
 * A `message` is JSON of `number` bytes, and after it bytes that belong to it (a screen, a history). The others are about a terminal:
 * `number` is its channel, which the app chose when it asked for the terminal, and `seq` counts the bytes of its output.
 */
const KINDS = ['message', 'output', 'input', 'ack'] as const
export type Kind = (typeof KINDS)[number]

const LENGTH = 4
const HEAD = 13
/** Larger than any screen with its history and images. */
const MAX_FRAME = 256 << 20
/** The first frame, before the other side has said who it is. */
const MAX_FIRST_FRAME = 64 << 10
const NOTHING = Buffer.alloc(0)

export interface Receiver {
  message(message: unknown, bytes: Buffer): void
  /** Output, input, or a word that output was read. */
  stream(kind: Exclude<Kind, 'message'>, channel: number, seq: number, bytes: Buffer): void
  /** The connection is gone. Said once. */
  closed(): void
}

/** One end of a connection. */
export class Link {
  private receiver: Receiver | null = null
  private limit = MAX_FIRST_FRAME
  private readonly head = Buffer.alloc(LENGTH)
  private headLength = 0
  /** The frame that is coming in, and how much of it is there. */
  private frame: Buffer | null = null
  private filled = 0

  constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => this.take(chunk))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => this.receiver?.closed())
  }

  /** Who hears what comes. */
  follow(receiver: Receiver): void {
    this.receiver = receiver
  }

  /** The other side is known: it may send large frames. */
  trust(): void {
    this.limit = MAX_FRAME
  }

  send(message: object, bytes: Uint8Array = NOTHING): void {
    const json = Buffer.from(JSON.stringify(message))
    this.put('message', json.length, 0, json, bytes)
  }

  stream(kind: Exclude<Kind, 'message'>, channel: number, seq: number, bytes: Uint8Array = NOTHING): void {
    this.put(kind, channel, seq, bytes)
  }

  /** Close it, after what was sent. */
  close(): void {
    this.socket.end(() => this.socket.destroy())
  }

  destroy(): void {
    this.socket.destroy()
  }

  private put(kind: Kind, number: number, seq: number, ...parts: Uint8Array[]): void {
    if (this.socket.destroyed) return
    const head = Buffer.allocUnsafe(LENGTH + HEAD)
    head.writeUInt32LE(
      parts.reduce((sum, part) => sum + part.length, HEAD),
      0
    )
    head.writeUInt8(KINDS.indexOf(kind), 4)
    head.writeUInt32LE(number, 5)
    head.writeDoubleLE(seq, 9)
    this.socket.cork()
    for (const part of [head, ...parts]) if (part.length) this.socket.write(part)
    this.socket.uncork()
  }

  /** Cut what comes into frames. A frame that comes in pieces is copied once, others not at all. */
  private take(chunk: Buffer): void {
    let at = 0
    while (at < chunk.length && !this.socket.destroyed) {
      if (!this.frame) {
        const used = chunk.copy(this.head, this.headLength, at)
        at += used
        this.headLength += used
        if (this.headLength < LENGTH) return
        this.headLength = 0
        const length = this.head.readUInt32LE(0)
        if (length < HEAD || length > this.limit) return void this.socket.destroy()
        if (chunk.length - at >= length) {
          this.read(chunk.subarray(at, at + length))
          at += length
          continue
        }
        this.frame = Buffer.allocUnsafe(length)
        this.filled = 0
      }
      const used = chunk.copy(this.frame, this.filled, at)
      at += used
      this.filled += used
      if (this.filled < this.frame.length) return
      const { frame } = this
      this.frame = null
      this.read(frame)
    }
  }

  private read(frame: Buffer): void {
    // Kinds of a later version say nothing here.
    const kind = KINDS[frame.readUInt8(0)]
    const number = frame.readUInt32LE(1)
    const rest = frame.subarray(HEAD)
    if (kind === 'message') this.receiver?.message(parsed(rest.subarray(0, number)), rest.subarray(number))
    else if (kind) this.receiver?.stream(kind, number, frame.readDoubleLE(5), rest)
  }
}

function parsed(json: Buffer): unknown {
  try {
    return JSON.parse(json.toString())
  } catch {
    return null
  }
}
