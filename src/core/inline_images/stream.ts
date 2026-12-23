import { MAX_COMMAND_BYTES, MAX_SEQUENCE_BYTES } from './limits'

/** `kitty`: `ESC _ G …`, `sixel`: `ESC P … q …`, `iterm2`: `ESC ] 1337;File= …`. */
export type ImageProtocol = 'kitty' | 'sixel' | 'iterm2'

const ESC = 0x1b
const BEL = 0x07
const CAN = 0x18
const SUB = 0x1a
const BACKSLASH = 0x5c
/** `_`, `P`, `]`: what makes an `ESC` the start of a string. */
const STARTS = new Set([0x5f, 0x50, 0x5d])

const ITERM2 = '\x1b]1337;File='
const LONGEST_HEAD = 64

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0))

/** Whose string starts with `head`; `undecided`: more is needed to tell. */
function protocolOf(head: string): ImageProtocol | 'undecided' | null {
  if (head === '\x1b_G') return 'kitty'
  if (head === ITERM2) return 'iterm2'
  if (head === '\x1b_' || ITERM2.startsWith(head)) return 'undecided'
  if (!/^\x1bP[\d;]*q?$/.test(head) || head.length > LONGEST_HEAD) return null
  return head.endsWith('q') ? 'sixel' : 'undecided'
}

/**
 * Takes the images out of a terminal's output, whose place in the text matters: everything else goes on unchanged and in
 * order. A sequence may be cut anywhere between two chunks; one that is too long or cancelled is dropped.
 */
export class ImageStream {
  /** The start of a string whose kind is not known yet. */
  private head = ''
  private protocol: ImageProtocol | null = null
  private parts: Uint8Array[] = []
  private size = 0
  /** In an image, the last byte was an `ESC`. */
  private escape = false

  /** Nothing is held back: the next byte starts something new. */
  get idle(): boolean {
    return !this.head && !this.protocol
  }

  /** `text` gets what is not an image, `image` the bytes between an image's `ESC` and its end (without both). */
  feed(bytes: Uint8Array, text: (part: Uint8Array) => void, image: (protocol: ImageProtocol, body: Uint8Array) => void): void {
    let at = 0
    while (at < bytes.length) {
      if (this.protocol) at = this.readImage(bytes, at, image)
      else if (this.head) at = this.readHead(bytes, at, text)
      else {
        const start = nextString(bytes, at)
        if (start > at) text(at === 0 && start === bytes.length ? bytes : bytes.subarray(at, start))
        if (start < bytes.length) this.head = '\x1b'
        at = start + 1
      }
    }
  }

  private readHead(bytes: Uint8Array, at: number, text: (part: Uint8Array) => void): number {
    const head = this.head + String.fromCharCode(bytes[at]!)
    const protocol = protocolOf(head)
    if (protocol === 'undecided') this.head = head
    else if (protocol) {
      this.protocol = protocol
      this.head = ''
      this.keep(ascii(head.slice(1)))
    } else {
      // Something else: it goes on, and this byte is looked at again.
      text(ascii(this.head))
      this.head = ''
      return at
    }
    return at + 1
  }

  private readImage(bytes: Uint8Array, at: number, image: (protocol: ImageProtocol, body: Uint8Array) => void): number {
    if (this.escape) {
      this.finish(image)
      if (bytes[at] === BACKSLASH) return at + 1
      // An `ESC` that starts something else ends the string too.
      this.head = '\x1b'
      return at
    }
    let end = at
    for (; end < bytes.length; end++) {
      const byte = bytes[end]!
      if (byte === ESC || byte === CAN || byte === SUB || (byte === BEL && this.protocol === 'iterm2')) break
    }
    this.keep(bytes.subarray(at, end))
    if (end === bytes.length) return end
    if (bytes[end] === ESC) this.escape = true
    else if (bytes[end] === BEL) this.finish(image)
    else this.forget()
    return end + 1
  }

  private keep(part: Uint8Array): void {
    this.size += part.length
    if (this.size > (this.protocol === 'kitty' ? MAX_COMMAND_BYTES : MAX_SEQUENCE_BYTES)) this.parts = []
    else if (part.length) this.parts.push(part)
  }

  private finish(image: (protocol: ImageProtocol, body: Uint8Array) => void): void {
    const { protocol, parts } = this
    this.forget()
    if (parts.length) image(protocol!, concat(parts))
  }

  private forget(): void {
    this.protocol = null
    this.parts = []
    this.size = 0
    this.escape = false
  }
}

/** Where the next string starts: an `ESC` with one of `STARTS`, or as the last byte. The length when there is none. */
function nextString(bytes: Uint8Array, from: number): number {
  for (let at = bytes.indexOf(ESC, from); at >= 0; at = bytes.indexOf(ESC, at + 1)) {
    if (at + 1 === bytes.length || STARTS.has(bytes[at + 1]!)) return at
  }
  return bytes.length
}

export function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}

const TERMINATOR = ascii('\x1b\\')

/** An image's sequence as a terminal reads it, from what `ImageStream` gave. */
export const sequence = (body: Uint8Array): Uint8Array => concat([Uint8Array.of(ESC), body, TERMINATOR])
