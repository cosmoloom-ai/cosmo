import type { AgentKind } from '../providers'
import type { SlashItem } from './composer_text'
import type { UsageLimit } from './limit_text'
import type { Tokens } from './usage_ledger'

export type ToolStatus = 'running' | 'ok' | 'error'

/**
 * `pending` waits for Allow once / Deny · `allowing`, `denying`: the user said so, the agent has not taken it yet · `allowed`,
 * `denied`: it has · `answered` in the terminal, or the agent moved on by itself · `expired` the run ended before an answer.
 */
export type PermissionState = 'pending' | 'allowing' | 'denying' | 'allowed' | 'denied' | 'answered' | 'expired'

/** The agent may still need something for it. */
export const isOpen = (state: PermissionState): boolean => state === 'pending' || state === 'allowing' || state === 'denying'

/**
 * How far a message to the agent came: `typed` into its terminal · `accepted`: its hook or record shows it · `unconfirmed`: neither did,
 * though the agent rests.
 */
export type Delivery = 'typed' | 'accepted' | 'unconfirmed'

export type DiffLineKind = 'context' | 'added' | 'removed'

export interface DiffLine {
  kind: DiffLineKind
  text: string
}

export interface DiffHunk {
  /** The `@@ … @@` line or a short label. */
  header: string
  lines: DiffLine[]
}

export type StepStatus = 'pending' | 'in_progress' | 'completed'

/** One step of an agent's plan (a Claude todo, a Codex plan step). */
export interface PlanStep {
  text: string
  status: StepStatus
}

/** How much of its context window a conversation uses, from the agent's own records. */
export interface ContextUsage {
  model: string
  /** Fresh input tokens of the last request. */
  input: number
  cache_read: number
  cache_write: number
  output: number
  /** The context window the agent reported (0: unknown, see `ContextUsage.window`). */
  window: number
}

export const ContextUsage = {
  /** Tokens the conversation takes now: all the last request sent and what it answered. */
  used: (u: ContextUsage): number => u.input + u.cache_read + u.cache_write + u.output,

  /** The reported window, else 1M for a long-context model (`[1m]`, or more used than 200k), else 200k. */
  window(u: ContextUsage): number {
    if (u.window > 0) return u.window
    return /\[1m\]|-1m$/i.test(u.model) || ContextUsage.used(u) > 200_000 ? 1_000_000 : 200_000
  },

  /** The used share of the window, 0 to 1. */
  fraction: (u: ContextUsage): number => Math.min(1, ContextUsage.used(u) / ContextUsage.window(u))
}

/** One thing in a session's chat. */
export type ChatItem =
  /** What the user (or Cosmo on the user's behalf) sent. */
  | { type: 'user_message'; text: string }
  /** The agent's reply, Markdown. */
  | { type: 'agent_text'; text: string }
  /** The agent's visible reasoning, Markdown. */
  | { type: 'thinking'; text: string }
  /** `input` is a one-line summary (command, file, pattern…). */
  | { type: 'tool_call'; id: string; name: string; input: string; output: string | null; status: ToolStatus }
  /** A file change the agent made or proposed. */
  | { type: 'diff'; file: string; hunks: DiffHunk[] }
  | { type: 'plan'; steps: PlanStep[] }
  /** The agent asks to do something: Allow once / Deny. */
  | { type: 'permission_request'; id: string; tool: string; detail: string; state: PermissionState }
  /**
   * The agent asked the user through `cosmo ask`: a question (options as chips plus a free reply) or, with `approval`,
   * Approve / Deny. It is also the Inbox item `item`; the card settles whichever of the two is answered.
   */
  | {
      type: 'ask'
      item: string
      approval: boolean
      /** The question without its option lines. */
      text: string
      options: string[]
      /** The command an approval is about. */
      command: string | null
      state: PermissionState
      reply: string | null
    }
  /** A message from another agent, or a reply delivered through Cosmo. */
  | { type: 'message'; from: string; text: string }
  /** A short line from Cosmo ("Resumed the session"). */
  | { type: 'status'; text: string }
  | { type: 'error'; text: string }
  /** The agent handed work to another one: session `id`. */
  | { type: 'task'; id: string; title: string; agent: AgentKind }

/** A chat item with its place in the session. */
export interface ChatEntry {
  /** Stable within the session; never reused. */
  seq: number
  /** Unix milliseconds when Cosmo added it. */
  ts: number
  /** Where it came from in the agent's record: reading that again updates the entry instead of adding a copy. */
  key: string | null
  /** For a message of the user, where Cosmo can tell. */
  delivery?: Delivery
  item: ChatItem
}

/** A change a reader wants made to a chat. */
export type ChatOp =
  /** Append, or replace the entry with this key. */
  | { kind: 'upsert'; key: string | null; item: ChatItem }
  /** A user message as the agent recorded it: not shown again when Cosmo sent it. */
  | { kind: 'user_seen'; key: string | null; text: string }
  | { kind: 'tool_result'; id: string; output: string; ok: boolean }
  | { kind: 'usage'; value: ContextUsage }
  /** What was shown while it came in is in the agent's record now, under another key. */
  | { kind: 'rekey'; from: string; to: string }
  /** The agent named the conversation (`custom`: the user did, in the agent). */
  | { kind: 'title'; text: string; custom: boolean }

/** Something a reader learned besides chat items. */
export type Signal =
  /** The agent's own UI is up and takes input. */
  | { kind: 'ready' }
  /** The agent's own session id (for resume). */
  | { kind: 'session_id'; value: string }
  /** The agent's record file (saved, so that a restart goes on reading it). */
  | { kind: 'source_path'; value: string }
  /** The agent asks for permission. `held`: Cosmo holds the request and answers it through the hook. */
  | { kind: 'permission_asked'; request: string; tool: string; detail: string; held: boolean }
  /** The agent took the answer to a request it held. `allow`: what it was, where the agent's side of it tells. */
  | { kind: 'permission_taken'; request: string; allow?: boolean }
  /** The agent wants no answer any more. */
  | { kind: 'permission_dropped'; request: string }
  /** The agent asks the user something and waits for the answer. */
  | { kind: 'question_asked'; request: string; text: string; options: string[] }
  /** The hook let go of a request; the agent shows its own prompt now. */
  | { kind: 'permission_released'; request: string }
  /** A tool finished: an open request for the same call (`detail` as in `permission_asked`) was answered elsewhere. */
  | { kind: 'tool_finished'; tool: string; detail: string }
  /** `text`: the prompt it began with, when the agent says it. */
  | { kind: 'turn_started'; text?: string }
  /** `left`: what goes on without it, when the agent says it. */
  | { kind: 'turn_ended'; left?: Left }
  /** What the agent left running is done, and it does not hear of that by itself. `text`: what to tell it. */
  | { kind: 'left_done'; what: 'helpers' | 'command'; text: string }
  /** The user broke a turn off, some time ago: whether the agent works again, its screen shows. */
  | { kind: 'interrupted' }
  /** An error ended the turn. */
  | { kind: 'turn_failed'; value: string }
  /** What a connected agent takes after a `/`, as it says itself. */
  | { kind: 'commands'; items: SlashItem[] }
  /** Cosmo cannot talk with the agent directly. `sign_in`: since nobody is signed in. */
  | { kind: 'no_link'; reason: string; sign_in: boolean }
  /** The agent stopped on a usage limit. */
  | { kind: 'usage_limit'; value: UsageLimit }
  /** What a turn used, from an agent that keeps no record Cosmo reads. */
  | ({ kind: 'turn_used' } & TurnUsage)

export interface TurnUsage {
  /** The turn's own name: what is told twice counts once. */
  turn: string
  model: string
  tokens: Tokens
  /** What the agent says it cost, in USD: this turn, or the conversation so far. */
  cost: { usd: number; of: 'turn' | 'conversation' } | null
}

/** A command that an agent left running when its turn was over. `pid`: where the agent tells it. */
export interface LeftCommand {
  title: string
  pid: number | null
}

/** What goes on when a turn is over: what the agent's own helpers do, and commands. */
export interface Left {
  helpers: string[]
  commands: LeftCommand[]
}

export const toolKey = (id: string): string => `tool:${id}`

/** `text` cut to `max` characters with an ellipsis (never through the middle of one). */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const split = /[\uD800-\uDBFF]/.test(text[max - 1] ?? '')
  return `${text.slice(0, split ? max - 1 : max)}…`
}

/** `text` cut to about `max` characters in its middle: what a program prints says at its end how it went. */
export function clipMiddle(text: string, max: number): string {
  if (text.length <= max) return text
  const start = Math.floor(max / 4)
  const end = text.slice(text.length - (max - start)).replace(/^[\uDC00-\uDFFF]/, '')
  return `${clip(text, start)}\n…${end}`
}

/** A line of Markdown as it reads, for places that show no more than a line; empty for a rule or the edge of a code block. A link that is still being written counts too. */
export const plainLine = (line: string): string =>
  /^\s*(?:(?:[-*_]\s*){3,}|(?:```|~~~).*)$/.test(line) ? '' : line
    .replace(/^\s*(?:(?:>|#{1,6}|[-*+])\s+)*/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)?/g, '$1')
    .replace(/\*\*|`/g, '')
    .trim()

/** The first line of `text` that has something in it, for titles and rows. */
export function oneLine(text: string, max: number): string {
  return clip(/\S.*/.exec(text)?.[0].trimEnd() ?? '', max)
}
