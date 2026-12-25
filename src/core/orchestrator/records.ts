import fs from 'node:fs'
import path from 'node:path'
import { SavedLink } from '../link/link'
import { now } from '../model'
import { slashCommand, type SlashItem } from '../session/composer_text'
import { Chat, NOTHING_SAVED, SAVED_REVISION } from '../session/chat'
import { dayOf } from '../session/stats'
import type { TurnUsage } from '../session/types'
import { logWarn, type Store } from '../store'
import { bool, fields, list, num, oneOf, optNum, optStr, str, strs } from '../util/fields'
import { reason } from '../util/paths'
import { importFiles } from './old_records'
import { type Limit, type Run, validSessionId, type Way } from './run'
import { SessionDb, type SessionRow } from './session_db'
import { RunSpec, RunState } from './types'

/** A session as it is saved, without its chat. */
export interface RunRecord {
  id: string
  spec: RunSpec
  state: RunState
  cwd: string
  branch: string | null
  started: number
  ended: number | null
  /** The agent's own session id. */
  session: string | null
  /** The agent's session file and how far Cosmo has read it. */
  source: string | null
  source_offset: number
  command: string[]
  ever_ready: boolean
  renamed: boolean
  /** Its parent waits for its answer. */
  owes: boolean
  /** See `Run`. */
  stopped_at: number | null
  counted_from: number
  hibernated: boolean
  account: string | null
  /** A fork whose first message is to point at the earlier conversation (`carryFile`). */
  carries: boolean
  /** What its agent was told last about dividing work. */
  told_how: string
  /** How much of its hook log was read when the window closed and its agent went on. */
  hooks_read: number | null
  limit: Limit | null
  /** When it goes on by itself after that limit. */
  limit_reset: number | null
  /** Its agent ended in the middle of a turn. */
  cut: boolean
  /** When the agent was told so (Unix seconds). */
  told: number[]
  /** See `Run`. */
  in_terminal: boolean | null
  way: Way | null
  offered: SlashItem[] | null
  /** The conversation with a connected agent that still runs. */
  link: SavedLink | null
}

const slashItemFrom = (raw: unknown): SlashItem => {
  const f = fields(raw)
  return slashCommand(str(f.name, ''), str(f.description, ''), str(f.hint, ''))
}

export const RunRecord = {
  from(raw: unknown): RunRecord {
    const f = fields(raw)
    return {
      id: str(f.id, ''),
      spec: RunSpec.from(f.spec),
      state: RunState.from(f.state),
      cwd: str(f.cwd, ''),
      branch: optStr(f.branch),
      started: num(f.started, 0),
      ended: optNum(f.ended),
      session: optStr(f.session),
      source: optStr(f.source),
      source_offset: num(f.source_offset, 0),
      command: strs(f.command),
      ever_ready: bool(f.ever_ready, false),
      renamed: bool(f.renamed, false),
      owes: bool(f.owes, false),
      stopped_at: optNum(f.stopped_at),
      counted_from: num(f.counted_from, 0),
      hibernated: bool(f.hibernated, false),
      account: optStr(f.account),
      carries: bool(f.carries, false),
      told_how: str(f.told_how, ''),
      hooks_read: optNum(f.hooks_read),
      limit: f.limit ? { resets_at: optNum(fields(f.limit).resets_at) } : null,
      limit_reset: optNum(f.limit_reset),
      cut: bool(f.cut, false),
      told: list(f.told, (at) => num(at, 0)),
      in_terminal: typeof f.in_terminal === 'boolean' ? f.in_terminal : null,
      way: f.way ? oneOf(f.way, ['terminal', 'connected'] as const, 'terminal') : null,
      offered: f.offered ? list(f.offered, slashItemFrom) : null,
      link: f.link ? SavedLink.from(f.link) : null
    }
  },

  of(run: Run): object {
    const { info, spec, source, command, ever_ready, renamed, owes, stopped_at, counted_from, account, carries, told_how, hooks_read, limit, cut, told, in_terminal, way, offered, proc } = run
    return {
      id: info.id,
      spec,
      state: info.state,
      cwd: info.cwd,
      branch: info.branch,
      started: info.started,
      ended: info.ended,
      session: info.session,
      source: source[0],
      source_offset: source[1],
      command,
      ever_ready,
      ...(renamed && { renamed }),
      ...(owes && { owes }),
      ...(stopped_at !== null && { stopped_at }),
      ...(counted_from > 0 && { counted_from }),
      ...(info.hibernated && { hibernated: true }),
      ...(account !== null && { account }),
      ...(carries && { carries }),
      ...(told_how && { told_how }),
      ...(hooks_read !== null && { hooks_read }),
      ...(limit && { limit }),
      ...(info.limit_reset !== null && { limit_reset: info.limit_reset }),
      ...(cut && { cut }),
      ...(told.length > 0 && { told }),
      ...(in_terminal !== null && { in_terminal }),
      ...(way !== null && { way }),
      ...(offered !== null && { offered }),
      ...(proc.link && proc.alive && { link: proc.link })
    }
  }
}

/** A saved session. Its chat may be megabytes, so it is read when somebody looks at it. */
export interface SavedRun {
  record: RunRecord
  /** Unix milliseconds. */
  written: number
  chat: () => Chat
}

/** Sessions loaded when a workspace opens: the ones written last. */
export const MAX_LOADED_SESSIONS = 200
/** A save that failed (a full disk) is tried again after this. */
const RETRY_MS = 5000

/** What the database holds of a run, as far as this Cosmo wrote or read it. */
interface Known {
  record: string
  written: number
  /** The revision of the chat that is saved. */
  revision: number
}

/** The saved sessions of a workspace. A run is saved a moment after it changed, and only what differs from what is saved. */
export class Records {
  readonly db: SessionDb
  private readonly known = new Map<string, Known>()
  private readonly due = new Map<Run, { timer: NodeJS.Timeout; at: number }>()

  constructor(private readonly dir: string) {
    this.db = new SessionDb(dir)
  }

  /** The sessions written last, newest start first; the ones in `always` however old. */
  async load(always: readonly string[]): Promise<SavedRun[]> {
    try {
      await importFiles(this.dir, this.db)
      return this.db.newest(always, MAX_LOADED_SESSIONS, (row) => this.read(row)).sort((a, b) => b.record.started - a.record.started)
    } catch (e) {
      logWarn(`the sessions in ${this.dir} cannot be read: ${reason(e)}`)
      return []
    }
  }

  private read({ id, record: text, written }: SessionRow): SavedRun | null {
    try {
      const record = RunRecord.from(JSON.parse(text))
      // It becomes part of paths.
      if (record.id !== id || !validSessionId(id)) return null
      this.known.set(id, { record: text, written, revision: SAVED_REVISION })
      return { record, written, chat: () => this.chat(id) }
    } catch (e) {
      logWarn(`session ${id} cannot be read: ${reason(e)}`)
      return null
    }
  }

  private chat(id: string): Chat {
    try {
      return Chat.from(this.db.chat(id))
    } catch (e) {
      logWarn(`the chat of session ${id} cannot be read: ${reason(e)}`)
      return Chat.from({})
    }
  }

  /** Save `run` within `ms`. */
  soon(run: Run, ms: number): void {
    const at = performance.now() + ms
    const known = this.due.get(run)
    if (known && known.at <= at) return
    clearTimeout(known?.timer)
    this.due.set(run, { at, timer: setTimeout(() => this.write(run), ms) })
  }

  /** Note what a turn of `run` used. That stays when the session is removed. */
  used({ id, info }: Run, used: TurnUsage): void {
    try {
      this.db.putTurn(info.agent, info.session ?? id, dayOf(now()), used)
    } catch (e) {
      logWarn(`what a turn of session ${id} used is not counted: ${reason(e)}`)
    }
  }

  /** Remove a run, with what is due for it. */
  forget(run: Run): void {
    this.cancel(run)
    this.known.delete(run.id)
    this.db.remove(run.id)
  }

  /** Write everything that is due now. */
  flush(): void {
    for (const run of [...this.due.keys()]) this.write(run)
  }

  close(): Promise<void> {
    return this.db.close()
  }

  private cancel(run: Run): void {
    clearTimeout(this.due.get(run)?.timer)
    this.due.delete(run)
  }

  private write(run: Run): void {
    this.cancel(run)
    const { id, proc: { link } } = run
    const known = this.known.get(id)
    const record = JSON.stringify(RunRecord.of(run))
    // A chat nobody has looked at is as it was saved.
    const chat = run.chatLoaded ? run.chat : null
    const revision = chat?.revision() ?? SAVED_REVISION
    if (known?.record === record && known.revision === revision) return
    const seen = link?.toJSON().seen
    // Never the same twice: that is how another Cosmo's write is told from ours.
    const written = Math.max(Date.now(), (known?.written ?? 0) + 1)
    try {
      this.db.put({ id, record, written }, known?.written ?? null, (whole) => {
        if (!chat || (!whole && known?.revision === revision)) return null
        return chat.savedSince(whole || !known ? NOTHING_SAVED : known.revision)
      })
      this.known.set(id, { record, written, revision })
      if (link && seen !== undefined) link.wasSaved(seen)
    } catch (e) {
      logWarn(`could not save session ${id}: ${reason(e)}`)
      this.soon(run, RETRY_MS)
    }
  }
}

/** The earlier conversation a fork carries, for an agent that cannot fork. */
export const carryFile = (store: Store, id: string): string => path.join(store.runsDir(), `${id}.carry.md`)

/** What Claude's hooks said in a run. */
export const hooksFile = (store: Store, id: string): string => path.join(store.runsDir(), `${id}.hooks.jsonl`)

/** Delete every file of a run in the runs folder: log, brief, hook log, messages, and its record from before there was a database. */
export function removeFiles(store: Store, id: string): void {
  for (const name of fs.readdirSync(store.runsDir())) if (name.startsWith(`${id}.`)) fs.rmSync(path.join(store.runsDir(), name), { force: true })
}
