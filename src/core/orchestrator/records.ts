import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { SavedLink } from '../link/link'
import { slashCommand, type SlashItem } from '../session/composer_text'
import { Chat, type ChatEntry } from '../session'
import { logWarn, readJson, type Store } from '../store'
import { mapLimit, sleep } from '../util/async'
import { bool, fields, list, num, oneOf, optNum, optStr, str, strs } from '../util/fields'
import { reason } from '../util/paths'
import type { Limit, Run, Way } from './run'
import { RunSpec, RunState } from './types'

/** A session as `.cosmo/runs/<id>.run.json` holds it, without its chat (the file's last field). */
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
  reported: boolean
  task_closed: boolean
  ever_ready: boolean
  renamed: boolean
  hibernated: boolean
  account: string | null
  /** A fork whose first message is to point at the earlier conversation (`carryFile`). */
  carries: boolean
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
      reported: bool(f.reported, false),
      task_closed: bool(f.task_closed, false),
      ever_ready: bool(f.ever_ready, false),
      renamed: bool(f.renamed, false),
      hibernated: bool(f.hibernated, false),
      account: optStr(f.account),
      carries: bool(f.carries, false),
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
    const { info, spec, source, command, task_closed, ever_ready, renamed, account, carries, hooks_read, limit, cut, told, in_terminal, way, offered, proc } = run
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
      reported: info.reported,
      task_closed,
      ever_ready,
      ...(renamed && { renamed }),
      ...(info.hibernated && { hibernated: true }),
      ...(account !== null && { account }),
      ...(carries && { carries }),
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
  /** When the file was written (Unix milliseconds). */
  written: number
  chat: () => Chat
}

/** Sessions loaded when a workspace opens: the ones written last. */
export const MAX_LOADED_SESSIONS = 200
const SUFFIX = '.run.json'
/** Where the chat begins. In a string the quotes would be escaped, so this is always the field. */
const CHAT_FIELD = ',"chat":'
/** Enough for everything before the chat, but for a very long prompt. */
const HEAD_BYTES = 64 << 10
const READS_AT_ONCE = 16

/** The workspace's sessions written last, newest start first; the ones in `always` however old. */
export async function loadRuns(store: Store, always: readonly string[]): Promise<SavedRun[]> {
  const names = (await fsp.readdir(store.runsDir()).catch(() => [])).filter((name) => name.endsWith(SUFFIX))
  const files = await mapLimit(names, READS_AT_ONCE, async (name) => {
    const file = path.join(store.runsDir(), name)
    const written = (await fsp.stat(file).catch(() => null))?.mtimeMs ?? 0
    return { file, written, wanted: always.includes(name.slice(0, -SUFFIX.length)) }
  })
  files.sort((a, b) => Number(b.wanted) - Number(a.wanted) || b.written - a.written)

  const found: SavedRun[] = []
  // A file that is no record leaves its place to the next one.
  for (let at = 0; at < files.length && found.length < MAX_LOADED_SESSIONS; ) {
    const part = files.slice(at, at + MAX_LOADED_SESSIONS - found.length)
    at += part.length
    found.push(...(await mapLimit(part, READS_AT_ONCE, ({ file, written }) => readRun(file, written))).filter((run) => run !== null))
  }
  return found.sort((a, b) => b.record.started - a.record.started)
}

async function readRun(file: string, written: number): Promise<SavedRun | null> {
  try {
    const head = await readHead(file)
    const end = head.indexOf(CHAT_FIELD)
    const record = end < 0 ? readJson(file, RunRecord.from) : RunRecord.from(JSON.parse(`${head.slice(0, end)}}`))
    // The id becomes part of paths: only the one the file has by its name.
    return record.id === path.basename(file, SUFFIX) ? { record, written, chat: () => readJson(file, (raw) => Chat.from(fields(raw).chat)) } : null
  } catch (e) {
    logWarn(`${file} is not a saved session: ${reason(e)}`)
    return null
  }
}

async function readHead(file: string): Promise<string> {
  const handle = await fsp.open(file, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** The JSON of items already written once: a long chat changes by a few of them between two saves. */
const itemTexts = new WeakMap<object, string>()

function itemText(item: object): string {
  let text = itemTexts.get(item)
  if (text === undefined) itemTexts.set(item, (text = JSON.stringify(item)))
  return text
}

function entryText({ item, ...place }: ChatEntry): string {
  return `${JSON.stringify(place).slice(0, -1)},"item":${itemText(item)}}`
}

/** The run's file: `JSON.stringify` of its record with the chat, without writing every item anew. */
export function recordText(run: Run): string {
  const { entries, ...rest } = run.chat.toJSON() as { entries: ChatEntry[] }
  const chat = `{"entries":[${entries.map(entryText).join(',')}],${JSON.stringify(rest).slice(1)}`
  return `${JSON.stringify(RunRecord.of(run)).slice(0, -1)}${CHAT_FIELD}${chat}}`
}

/** A save that failed (a full disk) is tried again after this. */
const RETRY_MS = 5000

/** Saves runs a moment after they changed, one write per file at a time, and only what differs from the file. */
export class RunSaver {
  private readonly due = new Map<Run, { timer: NodeJS.Timeout; at: number }>()
  /** What the file holds: the record and the chat's revision. */
  private readonly saved = new WeakMap<Run, string>()
  private readonly writing = new Map<Run, Promise<void>>()
  private readonly gone = new WeakSet<Run>()

  constructor(private readonly store: Store) {}

  /** Save `run` within `ms`. */
  soon(run: Run, ms: number): void {
    const at = performance.now() + ms
    const known = this.due.get(run)
    if (known && known.at <= at) return
    clearTimeout(known?.timer)
    this.due.set(run, { at, timer: setTimeout(() => void this.write(run), ms) })
  }

  /** Drop what is due for a run that is being removed; resolves when nothing of it is being written. */
  async forget(run: Run): Promise<void> {
    this.gone.add(run)
    clearTimeout(this.due.get(run)?.timer)
    this.due.delete(run)
    await this.writing.get(run)
  }

  /** Write everything that is due now. */
  async flush(): Promise<void> {
    await Promise.all([...this.due.keys()].map((run) => this.write(run)))
    await Promise.all(this.writing.values())
  }

  private write(run: Run): Promise<void> {
    clearTimeout(this.due.get(run)?.timer)
    this.due.delete(run)
    const before = this.writing.get(run)
    const job = (async () => {
      await before
      const now = `${run.chat.revision()} ${JSON.stringify(RunRecord.of(run))}`
      if (now === this.saved.get(run)) return
      try {
        const { link } = run.proc
        const seen = link?.toJSON().seen
        await replace(path.join(this.store.runsDir(), run.id + SUFFIX), recordText(run))
        this.saved.set(run, now)
        if (link && seen !== undefined) link.wasSaved(seen)
      } catch (e) {
        logWarn(`could not save session ${run.id}: ${reason(e)}`)
        if (!this.gone.has(run)) this.soon(run, RETRY_MS)
      }
    })()
    this.writing.set(run, job)
    return job.finally(() => {
      if (this.writing.get(run) === job) this.writing.delete(run)
    })
  }
}

/** Write a file through one beside it, without holding up the event loop: a conversation can be megabytes. */
async function replace(file: string, text: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp~`
  // What is there under this name was left by a crash, or is a planted link: never write through it.
  await fsp.rm(temp, { force: true })
  try {
    await fsp.writeFile(temp, text, { flush: true, flag: 'wx' })
    for (let tries = 0; ; tries++) {
      try {
        return await fsp.rename(temp, file)
      } catch (e) {
        // Windows refuses while another program (an antivirus) has the file open for a moment.
        if (process.platform !== 'win32' || tries >= 20) throw e
        await sleep(10)
      }
    }
  } catch (e) {
    await fsp.rm(temp, { force: true })
    throw e
  }
}

/** The earlier conversation a fork carries, for an agent that cannot fork. */
export const carryFile = (store: Store, id: string): string => path.join(store.runsDir(), `${id}.carry.md`)

/** What Claude's hooks said in a run. */
export const hooksFile = (store: Store, id: string): string => path.join(store.runsDir(), `${id}.hooks.jsonl`)

/** Delete every file of a run in the runs folder: record, log, brief, hook log, messages. */
export function removeFiles(store: Store, id: string): void {
  for (const name of fs.readdirSync(store.runsDir())) if (name.startsWith(`${id}.`)) fs.rmSync(path.join(store.runsDir(), name), { force: true })
}
