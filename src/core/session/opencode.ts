import fsp from 'node:fs/promises'
import path from 'node:path'
import type { ProviderSettings } from '../config'
import * as home from '../home'
import { run } from '../process'
import { ownEnv, resolveCommand } from '../providers/command'
import { opencodeMajor } from '../providers/opencode'
import type { Env } from '../providers/types'
import { filled, items, number, text } from './json'
import type { Json } from './json'
import { sameFolder } from './locate'
import { Reader } from './reader'
import type { ReaderContext } from './reader'
import type { ChatOp, Signal } from './types'

// OpenCode's chat comes from its own CLI, not from its database, whose tables change between releases: `session list`
// finds the run's session, `session export` gives the conversation. Each call starts a program, so the reader looks at the
// times of the data files and asks only when one of them moved. Reasoning is left out, as OpenCode's own view does; tool
// runs stay in the terminal.

/** Between looks at the data files. */
const LOOK_MS = 2000
/** Without a change it asks this often all the same… */
const QUIET_MS = 60_000
/** …or this often where the files say nothing: they are elsewhere, or asking changes them. */
const BLIND_MS = 10_000
/** When the files move but this conversation does not (another one goes on), it asks less and less often, down to this. */
const RAREST_MS = 10_000
const CLI_LIMIT_MS = 20_000

export class OpenCodeReader extends Reader {
  private readonly program: string
  private readonly env: Env
  private readonly data: string
  private session: string | null
  private readonly conversation: Conversation
  /** The data files after the last call, how long to wait after it at least, and when to call although they did not change. */
  private files = ''
  private gap = LOOK_MS
  private asked = 0
  private callAt = 0

  constructor(settings: ProviderSettings, private readonly ctx: ReaderContext) {
    super()
    this.program = resolveCommand(settings)
    this.env = ownEnv(settings)
    this.data = path.join(settings.env.get('XDG_DATA_HOME') || process.env.XDG_DATA_HOME || path.join(home.dir(), '.local', 'share'), 'opencode')
    this.session = ctx.session
    this.conversation = new Conversation(ctx.known ? Date.now() : 0)
  }

  position(): [file: string | null, offset: number] {
    return [null, 0]
  }

  override finish(): Promise<void> {
    this.callAt = 0
    this.asked = 0
    return super.finish()
  }

  protected async look(): Promise<void> {
    const before = await filesOf(this.data)
    const due = before !== this.files || Date.now() >= this.callAt
    if (due && Date.now() >= this.asked + this.gap) {
      const moved = await this.ask()
      this.files = await filesOf(this.data)
      const quiet = this.files !== '' && this.files === before
      this.asked = Date.now()
      this.gap = moved ? 0 : Math.min(RAREST_MS, Math.max(LOOK_MS, this.gap * 1.5))
      this.callAt = this.asked + (moved ? 0 : quiet ? QUIET_MS : BLIND_MS)
    }
    this.wakeIn(LOOK_MS)
  }

  /** Bring the chat up to date; whether there was something new. */
  private async ask(): Promise<boolean> {
    if (this.session === null) {
      this.session = await this.find()
      if (this.session === null) return false
      this.out.signal({ kind: 'session_id', value: this.session })
    }
    // In version 2 a plain `export` would open a folder of that name.
    const old = (await opencodeMajor(this.program)) === 1
    const exported = await this.cli(old ? ['export', this.session] : ['session', 'export', this.session], '{')
    const { ops, signals } = this.conversation.update(exported)
    for (const op of ops) this.out.op(op)
    for (const signal of signals) this.out.signal(signal)
    return ops.length > 0 || signals.length > 0
  }

  private async find(): Promise<string | null> {
    const list = await this.cli(['session', 'list', '--format', 'json', '-n', '20'], '[')
    const id = pickSession(items(list), this.ctx.cwd, this.ctx.started * 1000, (session) => this.ctx.claimed.has(claimKey(session)))
    if (id !== null) this.ctx.claimed.add(claimKey(id))
    return id
  }

  /** What a call prints, from the first `start` on (a notice may come before it). */
  private async cli(args: string[], start: string): Promise<Json | undefined> {
    try {
      const said = await run(this.program, args, { cwd: this.ctx.cwd, env: this.env, limit: CLI_LIMIT_MS })
      return JSON.parse(said.slice(said.indexOf(start))) as Json
    } catch {
      // No session yet, or not installed any more: the next call may work.
      return undefined
    }
  }
}

const claimKey = (session: string): string => `opencode-session:${session}`

/** The sizes and times of OpenCode's database and session files ('' when there are none). */
async function filesOf(data: string): Promise<string> {
  const names = (await fsp.readdir(data).catch(() => [])).filter((name) => /\.db(?:-wal)?$/.test(name) || name === 'storage').sort()
  const stats = await Promise.all(names.map((name) => fsp.stat(path.join(data, name)).catch(() => null)))
  return stats.map((stat) => (stat ? `${stat.size} ${stat.mtimeMs}` : '')).join(', ')
}

/** The newest session in `cwd` that was made when the run started or later (a few seconds' slack) and is not `taken`. */
export function pickSession(list: readonly Json[], cwd: string, startedMs: number, taken: (id: string) => boolean): string | null {
  const own = list.filter((s) => {
    const folder = filled(s.directory)
    return folder !== null && sameFolder(folder, cwd) && number(s.created) >= startedMs - 5000 && filled(s.id) !== null && !taken(text(s.id))
  })
  own.sort((a, b) => number(b.created) - number(a.created))
  return filled(own[0]?.id)
}

/** What was read of a conversation, so that only what changed goes on to the chat. */
export class Conversation {
  /** The text shown under each chat key. */
  private readonly shown = new Map<string, string>()
  /** Messages whose turn was signalled. */
  private readonly told = new Set<string>()

  /** `since` (ms): what was said before is in the chat already, under other names. */
  constructor(private readonly since = 0) {}

  /** The changes since the last export. */
  update(exported: Json | undefined): { ops: ChatOp[]; signals: Signal[] } {
    const ops: ChatOp[] = []
    const signals: Signal[] = []
    const show = (key: string, said: string, user: boolean): void => {
      const words = said.trim()
      if (!words || this.shown.get(key) === words) return
      this.shown.set(key, words)
      ops.push(user ? { kind: 'user_seen', key, text: words } : { kind: 'upsert', key, item: { type: 'agent_text', text: words } })
    }
    const tell = (id: string, kind: 'turn_started' | 'turn_ended'): void => {
      if (this.told.has(`${kind} ${id}`)) return
      this.told.add(`${kind} ${id}`)
      signals.push({ kind })
    }
    for (const m of items(exported?.messages)) {
      // Version 1 has the message's facts in `info` and its text in `parts`.
      const id = filled(m.info?.id) ?? filled(m.id)
      if (id === null || number((m.info ?? m).time?.created) < this.since) continue
      const key = `k:${id}`
      const parts = items(m.parts).filter((p) => text(p.type) === 'text' && !p.synthetic).map((p) => text(p.text))
      switch (text(m.info?.role) || text(m.type)) {
        case 'user':
          show(key, m.info ? parts.join('\n') : text(m.text), true)
          tell(id, 'turn_started')
          break
        case 'assistant':
          if (m.info) show(key, parts.join('\n'), false)
          else items(m.content).forEach((part, i) => text(part.type) === 'text' && show(`${key}:${i}`, text(part.text), false))
          if (/^(?:stop|length)$/.test(text(m.info?.finish))) tell(id, 'turn_ended')
          break
        case 'idle':
          tell(id, 'turn_ended')
      }
    }
    return { ops, signals }
  }
}
