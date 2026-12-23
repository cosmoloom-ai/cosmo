import type { RunInfo } from './orchestrator/types'
import type { AgentKind } from './providers'
import type { ChatItem, PermissionState } from './session'
import type { Chat } from './session/chat'

/**
 * What the agents did and when, across every session, newest first. Made from what Cosmo keeps anyway: when a session
 * started and ended, and its chat.
 */

/** A session as `collect` reads it. */
export interface Source {
  info: RunInfo
  chat: Pick<Chat, 'entries'>
}

/**
 * `message`: from the user (typed, a broadcast, an answer) · `received`: from another agent through `cosmo` · `replied`: the
 * agent's text · `permission`: its own request · `asked`: a question through `cosmo ask` · `reported`: `cosmo done`.
 */
export type Kind =
  | 'started' | 'message' | 'received' | 'replied' | 'tool' | 'edit' | 'permission' | 'asked' | 'reported' | 'error' | 'done' | 'failed' | 'stopped'

export const Kind = {
  /** Its text's key in the locales. */
  key: (kind: Kind): string => `activity.${kind}`
}

/** One line of the log. */
export interface Entry {
  /** Unix milliseconds. */
  ts: number
  /** Its place in the session. With `run` it is the line's identity. */
  seq: number
  run: string
  title: string
  agent: AgentKind
  role: string
  kind: Kind
  /** One line: the message, the tool and its input, the file. */
  text: string
  /** Who sent a `received` message (a role). */
  from: string | null
  /** How a permission request or question was answered, if it was. */
  state: PermissionState | null
}

/** The newest chat items looked at per session, and the lines returned at most. */
const PER_SESSION = 400
const MAX = 2000
const TEXT_LENGTH = 200

/** Every session's activity, newest first, or only that of some kinds. Each session is in order already, so only the lines returned are made. */
export function collect(sources: readonly Source[], kinds: readonly Kind[] | null = null): Entry[] {
  const heads = sources.map((source) => only(newestFirst(source), kinds)).flatMap((lines) => next(lines) ?? [])
  const out: Entry[] = []
  while (out.length < MAX && heads.length > 0) {
    let at = 0
    for (let i = 1; i < heads.length; i++) if (heads[i]!.entry.ts > heads[at]!.entry.ts) at = i
    const { entry, lines } = heads[at]!
    out.push(entry)
    const following = next(lines)
    if (following) heads[at] = following
    else heads.splice(at, 1)
  }
  return out
}

function* only(lines: Generator<Entry, void>, kinds: readonly Kind[] | null): Generator<Entry, void> {
  for (const line of lines) if (!kinds || kinds.includes(line.kind)) yield line
}

function next(lines: Generator<Entry, void>): { entry: Entry; lines: Generator<Entry, void> } | null {
  const { value } = lines.next()
  return value ? { entry: value, lines } : null
}

function* newestFirst({ info, chat }: Source): Generator<Entry, void> {
  const line = (ts: number, seq: number, kind: Kind): Entry => ({
    ts, seq, run: info.id, title: info.title, agent: info.agent, role: info.role, kind, text: '', from: null, state: null
  })
  const started = info.started * 1000
  const entries = chat.entries()
  const { state } = info
  if (info.ended !== null && (state === 'done' || state === 'failed' || state === 'stopped')) {
    // The end is counted in seconds: never before what was said last.
    yield line(Math.max(info.ended * 1000, entries.at(-1)?.ts ?? started), Number.MAX_SAFE_INTEGER, state)
  }
  for (let i = entries.length - 1; i >= Math.max(entries.length - PER_SESSION, 0); i--) {
    const { ts, seq, item } = entries[i]!
    const said = describe(item)
    if (said) yield { ...line(ts, seq + 1, said.kind), ...said }
  }
  yield line(started, 0, 'started')
}

type Said = Pick<Entry, 'kind' | 'text'> & Partial<Pick<Entry, 'from' | 'state'>>

/** What a chat item is in the log; null: nothing. */
function describe(item: ChatItem): Said | null {
  switch (item.type) {
    case 'user_message':
      return { kind: 'message', text: firstLine(item.text) }
    case 'message':
      return item.from === 'you' ? { kind: 'message', text: firstLine(item.text) } : { kind: 'received', text: firstLine(item.text), from: item.from }
    case 'agent_text':
      return { kind: 'replied', text: firstLine(item.text) }
    case 'tool_call':
      return { kind: 'tool', text: firstLine(`${item.name} ${firstLine(item.input)}`) }
    case 'diff':
      return { kind: 'edit', text: item.file }
    case 'permission_request':
      return { kind: 'permission', text: firstLine(item.detail ? `${item.tool}: ${firstLine(item.detail)}` : item.tool), state: item.state }
    case 'ask':
      return { kind: 'asked', text: firstLine(item.text), state: item.state }
    case 'done':
      return item.summary.trim() ? { kind: 'reported', text: firstLine(item.summary) } : null
    case 'error':
      // `Claude Code exited with an error:`, and what it was.
      return { kind: 'error', text: firstLine(item.text.replace(/:\s*\n\s*/, ': ')) }
    default:
      return null
  }
}

/** The first line with something in it, cut to a row's length. */
function firstLine(text: string): string {
  const line = /\S.*/.exec(text)?.[0].trimEnd() ?? ''
  if (line.length <= TEXT_LENGTH) return line
  const letters = [...line.slice(0, 2 * TEXT_LENGTH)]
  return letters.length > TEXT_LENGTH ? `${letters.slice(0, TEXT_LENGTH - 1).join('')}…` : letters.join('')
}
