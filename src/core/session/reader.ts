import fsp from 'node:fs/promises'
import { logWarn } from '../store/log'
import { sleep } from '../util/async'
import { LineReader } from '../util/line_reader'
import { reason } from '../util/paths'
import { Emit } from './emit'
import { parse } from './json'
import type { Json } from './json'
import type { ChatOp, Signal } from './types'
import { watchFile } from './watch_file'

/** Told what is new in an agent's record: put `ops` into the chat first, then act on `signals`. */
export type Deliver = (ops: ChatOp[], signals: Signal[]) => void

/** Follows an agent's own record of a session while it runs. */
export interface SourceReader {
  start(deliver: Deliver): void
  /** The record file and how far it is read: saved with the run, so that a restart goes on from there. */
  position(): [file: string | null, offset: number]
  /** Read what is left, deliver it and stop. */
  finish(): Promise<void>
  /** Stop now; nothing more is delivered. */
  stop(): void
}

/** What a reader needs to find and follow its record. */
export interface ReaderContext {
  /** The folder the agent works in. */
  cwd: string
  /** Unix seconds when this process started: a new session's file is younger. */
  started: number
  /** The agent's session id, when known (a resume, or Claude's `--session-id`). */
  session: string | null
  /** Where an earlier process of this session left off. */
  source: string | null
  offset: number
  /** Claude: the run's hook log. */
  hooks: string | null
  /** How much of it is known already; without it, all that is there. */
  hooks_read?: number | null
  /** What the agent said before the reader starts is in the chat already, under other names. */
  known?: boolean
  /** Files that sessions follow already, shared by all readers: two runs in one folder never take the same file. */
  claimed: Set<string>
  /** The agent's own folder for this run (the account it runs under); null: the usual one. */
  home: string | null
}

/** Bytes read before what they hold is delivered: a long record comes in pieces and never holds everything else up. */
const SLICE = 256 * 1024
/** Of a record longer than this only the end is read: the chat keeps no more. */
const LONGEST = 64 << 20
/** The least time between two looks while a record grows without pause. */
const PAUSE_MS = 30

/** The part all readers share: one look at a time, a new one whenever a watched file changes. */
export abstract class Reader implements SourceReader {
  protected readonly out = new Emit()
  private deliver: Deliver | null = null
  private looking: Promise<void> | null = null
  private due = false
  private readonly watches = new Map<string, () => void>()
  private timer: NodeJS.Timeout | undefined
  private lastProblem = ''

  abstract position(): [file: string | null, offset: number]

  /** Put what is new into `out`. */
  protected abstract look(): Promise<void>

  start(deliver: Deliver): void {
    this.deliver = deliver
    this.wake()
  }

  async finish(): Promise<void> {
    this.wake()
    while (this.looking) await this.looking
    this.stop()
  }

  stop(): void {
    this.deliver = null
    clearTimeout(this.timer)
    for (const stop of this.watches.values()) stop()
    this.watches.clear()
  }

  protected wake = (): void => {
    if (!this.deliver) return
    this.due = true
    this.looking ??= this.lookWhileDue()
  }

  private async lookWhileDue(): Promise<void> {
    while (this.due && this.deliver) {
      this.due = false
      try {
        await this.look()
      } catch (e) {
        const problem = reason(e)
        if (problem !== this.lastProblem) logWarn(`reading an agent's record: ${problem}`)
        this.lastProblem = problem
      }
      this.pass(this.out.takeOps(), this.out.takeSignals())
      if (this.due) await sleep(PAUSE_MS)
    }
    this.looking = null
  }

  private pass(ops: ChatOp[], signals: Signal[]): void {
    if (ops.length > 0 || signals.length > 0) this.deliver?.(ops, signals)
  }

  /** Look again when `file` changes. */
  protected watch(file: string): void {
    if (this.deliver && !this.watches.has(file)) this.watches.set(file, watchFile(file, this.wake))
  }

  protected unwatch(file: string): void {
    this.watches.get(file)?.()
    this.watches.delete(file)
  }

  /** Look again after `ms`. */
  protected wakeIn(ms: number): void {
    clearTimeout(this.timer)
    if (this.deliver) this.timer = setTimeout(this.wake, ms).unref()
  }

  /** Hand every new record of `lines` to `take`, with the byte its line starts at. The chat gets them piece by piece. */
  protected async readNew(lines: LineReader, take: (record: Json, offset: number) => void): Promise<void> {
    if (lines.offset === 0) lines.offset = await nearEnd(lines.file)
    while (this.deliver) {
      const found = await lines.read(SLICE)
      if (found.lines.length === 0) return
      found.lines.forEach((line, i) => {
        const record = parse(line)
        if (record) take(record, found.starts[i]!)
      })
      // Signals wait for the end: "the turn is over" comes after all that was said in it.
      this.pass(this.out.takeOps(), [])
    }
  }
}

/** Where to start in a file: at its start, or not far from the end of a very long one. The line cut there is no JSON and falls out by itself. */
async function nearEnd(file: string): Promise<number> {
  const size = (await fsp.stat(file).catch(() => null))?.size ?? 0
  return Math.max(0, size - LONGEST)
}
