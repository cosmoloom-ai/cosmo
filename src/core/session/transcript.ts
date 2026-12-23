import fsp from 'node:fs/promises'
import { LineReader } from '../util/line_reader'
import type { Emit } from './emit'
import type { Json } from './json'
import { sameFolder } from './locate'
import type { Created } from './locate'
import { Reader } from './reader'
import type { ReaderContext } from './reader'

/** All that is special about an agent's transcripts: where they are, whose they are and what a record in them means. */
export interface TranscriptFormat {
  /** Session files created at `since` (Unix ms) or later. */
  recent(since: number): Promise<Created[]>
  /** The file of a known session. */
  byId(session: string): Promise<string | null>
  /** The session's id and the folder it works in, as far as the agent wrote them down yet. */
  about(file: string): Promise<{ session: string | null; folder: string | null }>
  /** Put what a record means for the chat into `out`. `offset`: the byte its line starts at in `file`. */
  record(v: Json, out: Emit, file: string, offset: number): void
}

const FIRST_LOOK_MS = 1000
/** Looks for a file that does not come get rarer up to this: a new session's comes with the first prompt, a known one's may be gone. */
const RAREST_NEW_MS = 3000
const RAREST_KNOWN_MS = 30_000
/** A file that says no folder this long after it was made is taken to be of the run. */
const UNNAMED_MS = 5000

/** Finds the transcript of a run and follows it. */
export class TranscriptReader extends Reader {
  private lines: LineReader | null = null
  private wait = FIRST_LOOK_MS

  constructor(
    private readonly ctx: ReaderContext,
    private readonly format: TranscriptFormat
  ) {
    super()
    if (ctx.source === null) return
    ctx.claimed.add(ctx.source)
    this.lines = new LineReader(ctx.source, ctx.offset)
  }

  position(): [file: string | null, offset: number] {
    return [this.lines?.file ?? null, this.lines?.offset ?? 0]
  }

  protected async look(): Promise<void> {
    this.lines ??= await this.find()
    if (!this.lines) {
      this.wakeIn(this.wait)
      this.wait = Math.min(this.wait * 1.2, this.ctx.session === null ? RAREST_NEW_MS : RAREST_KNOWN_MS)
      return
    }
    const { file } = this.lines
    this.watch(file)
    await this.readNew(this.lines, (record, offset) => this.format.record(record, this.out, file, offset))
  }

  private async find(): Promise<LineReader | null> {
    const { session, claimed } = this.ctx
    const file = session === null ? await this.newFile() : await this.format.byId(session)
    // Another run may have taken it while this one looked at it.
    if (file === null || (session === null && claimed.has(file))) return null
    claimed.add(file)
    const found = await this.format.about(file)
    if (found.session !== null && found.session !== session) this.out.signal({ kind: 'session_id', value: found.session })
    this.out.signal({ kind: 'source_path', value: file })
    return new LineReader(file, session === null ? 0 : await this.oldPart(file))
  }

  /** The newest file made since the run started that names the run's folder; a file that names none only after a while. */
  private async newFile(): Promise<string | null> {
    const files = (await this.format.recent((this.ctx.started - 2) * 1000)).filter(({ file }) => !this.ctx.claimed.has(file))
    let unnamed: string | null = null
    for (const { file, at } of files.sort((a, b) => b.at - a.at)) {
      const { folder } = await this.format.about(file)
      if (folder !== null && sameFolder(folder, this.ctx.cwd)) return file
      if (folder === null && Date.now() - at > UNNAMED_MS) unnamed ??= file
    }
    return unnamed
  }

  /** How much of a resumed session's file was there before this run: its chat has that already. */
  private async oldPart(file: string): Promise<number> {
    const stat = await fsp.stat(file)
    return stat.birthtimeMs >= this.ctx.started * 1000 ? 0 : stat.size
  }
}
