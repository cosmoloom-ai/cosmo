/** A growing buffer for terminal output. */
export class Bytes {
  private data = Buffer.allocUnsafe(1 << 14)
  private length = 0

  private room(more: number): void {
    if (this.length + more <= this.data.length) return
    const bigger = Buffer.allocUnsafe(Math.max(this.data.length * 2, this.length + more))
    this.data.copy(bigger, 0, 0, this.length)
    this.data = bigger
  }

  text(text: string): void {
    // At most three bytes for a UTF-16 unit.
    this.room(text.length * 3)
    this.length += this.data.write(text, this.length, 'utf8')
  }

  bytes(bytes: Uint8Array): void {
    this.room(bytes.length)
    this.data.set(bytes, this.length)
    this.length += bytes.length
  }

  /** One code point. */
  char(code: number): void {
    if (code >= 0x80) return this.text(String.fromCodePoint(code))
    this.room(1)
    this.data[this.length++] = code
  }

  /** What was written; the buffer must not be used after. */
  take(): Buffer {
    return this.data.subarray(0, this.length)
  }
}
