import type { TermSession } from '../term'
import { fields, num, optStr, str } from '../util/fields'
import { coalesce } from '../util/timing'

/** What is saved of a terminal. */
export interface ShellEntry {
  id: string
  /** "Terminal 2" is number 2: the lowest that was free when it opened. */
  n: number
  cwd: string
  /** The name the user gave it. */
  name?: string
}

export const ShellEntry = {
  /** Null: not an entry. */
  from(raw: unknown): ShellEntry | null {
    try {
      const { id, n, cwd, name, ...more } = fields(raw)
      const named = optStr(name)
      return { ...more, id: str(id), n: num(n), cwd: str(cwd), ...(named ? { name: named } : {}) }
    } catch {
      return null
    }
  }
}

/** A prompt has been drawn when nothing more came for a moment. */
const PROMPT_QUIET_MS = 150
const PROMPT_AT_LATEST_MS = 2_000

type Use = (session: TermSession) => void

/** A terminal: its saved entry and, while it runs, its shell. */
export class Shell {
  /** `waiting`: its workspace is in the background, and its shell starts when somebody needs it. `failed`: `error` says why. */
  status: 'waiting' | 'starting' | 'running' | 'failed' = 'starting'
  session: TermSession | null = null
  /** The shell it runs, or the program instead of one; null: not known. */
  program: string | null = null
  error: string | null = null
  /** Somebody needs its shell, so it must not wait. */
  wanted = false
  /** What to do with its shell, in order, until all that came before is done. */
  private readonly queue: { use: Use; at_prompt: boolean }[] = []
  private draining = false

  constructor(
    readonly entry: ShellEntry,
    /** Not saved: a pane that runs one program and goes with it. */
    readonly temp = false
  ) {}

  get id(): string {
    return this.entry.id
  }

  /** Do `use` with its shell: now, or once it runs and has what came before. False: it has none. */
  with(use: Use, at_prompt = false): boolean {
    if (this.status === 'failed') return false
    if (this.status === 'running' && !this.draining) use(this.session!)
    else this.queue.push({ use, at_prompt })
    return true
  }

  /** Its shell runs. `fresh`: it was started just now, and has no prompt yet. */
  run(session: TermSession, fresh: boolean): void {
    this.status = 'running'
    this.session = session
    this.error = null
    void this.drain(session, fresh)
  }

  private async drain(session: TermSession, fresh: boolean): Promise<void> {
    this.draining = true
    for (let next = this.queue.shift(); next; next = this.queue.shift()) {
      if (next.at_prompt && fresh) {
        await prompt(session)
        fresh = false
      }
      next.use(session)
    }
    this.draining = false
  }

  fail(why: string): void {
    this.status = 'failed'
    this.session = null
    this.error = why
    this.queue.length = 0
  }

  /** It starts over; what is typed meanwhile waits. */
  restart(): void {
    this.status = 'starting'
    this.session = null
    this.error = null
  }
}

/** A command line typed before the prompt is there would show twice. */
function prompt(session: TermSession): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      settled.cancel()
      off()
      resolve()
    }
    const settled = coalesce(done, PROMPT_QUIET_MS, PROMPT_AT_LATEST_MS)
    const printed = (): void => {
      if (session.quietFor() !== null) settled()
    }
    // The screen it was restored with is not its prompt.
    const off = session.on('change', printed)
    const timer = setTimeout(done, PROMPT_AT_LATEST_MS)
    printed()
  })
}
