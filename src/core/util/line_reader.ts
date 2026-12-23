import fsp from 'node:fs/promises'
import { logWarn } from '../store/log'

const CHUNK = 256 * 1024
/** A longer line is left out: it would be a picture or a whole file in one record. */
export const LONGEST_LINE = 8 << 20
const NEWLINE = 10

/** Some whole lines of a file, one after the other. */
export interface LineBlock {
  /** The lines with their ends. */
  bytes: Buffer
  /** Where in the file `bytes` starts, and where the next block does. */
  start: number
  end: number
}

/** The whole lines of a file from `from` (the start of a line) on, in the pieces they are read in. A last line without its end is left. */
export async function* lineBlocks(handle: fsp.FileHandle, from: number, piece = CHUNK): AsyncGenerator<LineBlock> {
  /** The start of a line whose end is not read yet; nothing when it is too long. */
  let begun: Buffer[] = []
  let length = 0
  for (let at = from; ; ) {
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(piece), 0, piece, at)
    if (bytesRead === 0) return
    const read = buffer.subarray(0, bytesRead)
    const whole = read.lastIndexOf(NEWLINE) + 1
    if (whole > 0) {
      const tooLong = length > LONGEST_LINE
      const skip = tooLong ? read.indexOf(NEWLINE) + 1 : 0
      const lines = read.subarray(skip, whole)
      yield { bytes: begun.length > 0 ? Buffer.concat([...begun, lines]) : lines, start: tooLong ? at + skip : at - length, end: at + whole }
      begun = []
      length = 0
    }
    if (whole < bytesRead) begun.push(read.subarray(whole))
    length += bytesRead - whole
    if (length > LONGEST_LINE) begun = []
    at += bytesRead
  }
}

/** The new lines of a file, without their ends. */
export interface NewLines {
  lines: string[]
  /** The byte each line starts at. */
  starts: number[]
  /** The file was cut short or replaced: these are its first lines. */
  restarted: boolean
}

/**
 * Reads a file that only grows (a JSONL log, a transcript) a piece at a time: each `read` gives the complete lines
 * added since the last one. A file cut short or replaced is read again from its start.
 */
export class LineReader {
  private inode = 0
  private busy: Promise<unknown> = Promise.resolve()

  constructor(
    readonly file: string,
    /** Where the next read starts: always the start of a line. */
    public offset = 0
  ) {}

  /** The new lines: those in about `maxBytes` (the next call goes on from there), but at least one. */
  read(maxBytes = Infinity): Promise<NewLines> {
    const next = this.busy.then(() => this.readNow(maxBytes))
    this.busy = next.catch(() => {})
    return next
  }

  private async readNow(maxBytes: number): Promise<NewLines> {
    const found: NewLines = { lines: [], starts: [], restarted: false }
    let handle: fsp.FileHandle
    try {
      handle = await fsp.open(this.file, 'r')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return found
      throw e
    }
    try {
      const { size, ino } = await handle.stat()
      found.restarted = size < this.offset || (this.inode !== 0 && ino !== this.inode)
      this.inode = ino
      if (found.restarted) this.offset = 0
      if (size === this.offset) return found
      const from = this.offset
      const piece = Math.min(CHUNK, maxBytes)
      for await (const block of lineBlocks(handle, from, piece)) {
        if (block.start > this.offset) logWarn(`left out a line of ${block.start - this.offset} bytes in ${this.file}`)
        split(block, found)
        this.offset = block.end
        if (found.lines.length > 0 && block.end - from + piece > maxBytes) break
      }
      return found
    } finally {
      await handle.close()
    }
  }
}

function split({ bytes, start }: LineBlock, { lines, starts }: NewLines): void {
  for (let at = 0; at < bytes.length; ) {
    const end = bytes.indexOf(NEWLINE, at)
    lines.push(bytes.toString('utf8', at, bytes[end - 1] === 13 && end > at ? end - 1 : end))
    starts.push(start + at)
    at = end + 1
  }
}
