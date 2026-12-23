/** A longer line is left out: no agent has something to say that needs it. */
const LONGEST = 64 << 20
const NEWLINE = 10

/** Cuts output into lines, as it comes. */
export class Lines {
  /** The start of a line whose end has not come yet. */
  private begun: Buffer[] = []
  private length = 0

  constructor(private readonly take: (line: string) => void) {}

  add(chunk: Buffer): void {
    let at = 0
    for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, at)) {
      this.finish(chunk.subarray(at, end))
      at = end + 1
    }
    this.length += chunk.length - at
    if (this.length > LONGEST) this.begun = []
    else if (at < chunk.length) this.begun.push(chunk.subarray(at))
  }

  /** The program ended: what it said last may have no end. */
  end(): void {
    this.finish(Buffer.alloc(0))
  }

  private finish(rest: Buffer): void {
    const fits = this.length + rest.length <= LONGEST
    const line = fits ? (this.begun.length > 0 ? Buffer.concat([...this.begun, rest]) : rest).toString('utf8').trim() : ''
    this.begun = []
    this.length = 0
    if (line) this.take(line)
  }
}
