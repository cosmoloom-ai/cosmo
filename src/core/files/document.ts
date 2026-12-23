import fsp from 'node:fs/promises'
import path from 'node:path'
import { replaceFile } from '../store'
import { type Eol, detectEol } from './text'

/** Larger files are not opened as text. */
const MAX_TEXT = 5 * 1024 * 1024
/** A NUL among the first bytes: not text. */
const SNIFFED = 8_000

const BOM = '\ufeff'

/** What a save came to. `conflict`: the disk holds something else, `disk` (null: gone, binary, too large or not UTF-8). */
export type Saved = { kind: 'saved' } | { kind: 'superseded' } | { kind: 'conflict'; disk: string | null }

interface Read {
  bytes: Buffer
  text: string
  eol: Eol | null
  bom: boolean
  utf8: boolean
}

/** `null`: missing, binary or too large. */
async function read(file: string): Promise<Read | null> {
  try {
    if ((await fsp.stat(file)).size > MAX_TEXT) return null
    const bytes = await fsp.readFile(file)
    if (bytes.subarray(0, SNIFFED).includes(0)) return null
    const raw = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
    const bom = raw.startsWith(BOM)
    const text = bom ? raw.slice(1) : raw
    return { bytes, text: text.replaceAll('\r\n', '\n'), eol: detectEol(text), bom, utf8: isUtf8(bytes) }
  } catch {
    return null
  }
}

function isUtf8(bytes: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/**
 * A text file open in an editor. It knows what the disk held when the editor last read or wrote it, so that a save never
 * writes over someone else's change, and saves go one after another, the newest text last.
 */
export class TextDocument {
  private last: Promise<unknown> = Promise.resolve()
  private asked = 0

  private constructor(
    readonly file: string,
    private disk: string,
    /** The file's own line ending; null while it has no line break. */
    readonly eol: Eol | null,
    private readonly bom: boolean,
    /** Not UTF-8: writing it back would change what could not be read. */
    readonly read_only: boolean
  ) {}

  /** `null` when the file is missing, binary or too large. */
  static async open(file: string): Promise<TextDocument | null> {
    const found = await read(file)
    return found && new TextDocument(file, found.text, found.eol, found.bom, !found.utf8)
  }

  /** The text as last read or written: line feeds, no byte order mark. */
  get text(): string {
    return this.disk
  }

  /** Read the file again: null when it is as this document knows it, else what it holds now (as in a conflict). */
  async changed(): Promise<{ disk: string | null } | null> {
    await this.last
    const now = await read(this.file)
    const disk = now?.utf8 || this.read_only ? (now?.text ?? null) : null
    return disk === this.disk ? null : { disk }
  }

  /** The editor took the text the disk holds now. */
  reload(disk: string): void {
    this.disk = disk
  }

  /** Write `text` (as `textForSave` gives it). `force` writes over whatever the disk holds. */
  save(text: string, force = false): Promise<Saved> {
    const ticket = ++this.asked
    return this.inTurn(() => (ticket === this.asked ? this.write(text, force) : { kind: 'superseded' }))
  }

  /**
   * Write what the editor holds as it closes: into the file, or as a copy in the folder `recovered` when the disk
   * changed, the file cannot be written, or `paused` (the user chose to keep both). Returns the copy's path.
   */
  leave(text: string, recovered: string, paused = false): Promise<string | null> {
    this.asked++
    return this.inTurn(async () => {
      const saved = paused ? null : await this.write(text, false).catch(() => null)
      if (saved?.kind === 'saved') return null
      const copy = path.join(recovered, `${Date.now()}-${path.basename(this.file)}`)
      replaceFile(copy, this.encode(text))
      return copy
    })
  }

  private inTurn<T>(job: () => T | Promise<T>): Promise<T> {
    const done = this.last.then(job)
    this.last = done.catch(() => {})
    return done
  }

  private encode = (text: string): string => (this.bom ? BOM + text : text)

  private async write(text: string, force: boolean): Promise<Saved> {
    const now = await read(this.file)
    const disk = now?.utf8 ? now.text : null
    if (this.read_only || (!force && disk !== this.disk)) return { kind: 'conflict', disk }
    // Compared once more as it is replaced: another program may write between the reading and here.
    if (!replaceFile(this.file, this.encode(text), force ? null : now!.bytes)) return { kind: 'conflict', disk: (await read(this.file))?.text ?? null }
    this.disk = text.replaceAll('\r\n', '\n')
    return { kind: 'saved' }
  }
}
