import path from 'node:path'
import { t } from '../i18n'
import { now } from '../model'
import { parseApplyPatch } from './diff'
import type { Emit } from './emit'
import { filled, items, number, parse, seconds, text } from './json'
import type { Json } from './json'
import { errorLimit, stillHolds } from './limit_text'
import type { UsageLimit } from './limit_text'
import { agentHome, createdSince, headRecords, namesIn } from './locate'
import type { Created } from './locate'
import { TranscriptReader } from './transcript'
import type { TranscriptFormat } from './transcript'
import type { ReaderContext } from './reader'
import type { Marks } from './scan_lines'
import { resultText, toolArgs } from './tools'

// Codex writes `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`: a `session_meta` record, then `event_msg`
// records (what was said, turns, errors, tokens) and `response_item` records (tool calls and their results). It has no
// hook to add for one run, so approvals come from its terminal and are answered with keys.

/** `$CODEX_HOME/sessions`, usually `~/.codex/sessions`. */
export const sessionsDir = (home: string | null = null): string => path.join(agentHome(home, 'CODEX_HOME', '.codex'), 'sessions')

export const codexReader = (ctx: ReaderContext): TranscriptReader => new TranscriptReader(ctx, new Rollouts(sessionsDir(ctx.home)))

/** Every rollout under `dir`, the newest day first. Folders are read only as far as the caller goes on. */
export async function* rollouts(dir: string, depth = 0): AsyncGenerator<string> {
  const names = (await namesIn(dir)).sort().reverse()
  for (const name of names) if (name.startsWith('rollout-') && name.endsWith('.jsonl')) yield path.join(dir, name)
  // Years, months and days are numbers.
  if (depth < 3) for (const name of names) if (/^\d+$/.test(name)) yield* rollouts(path.join(dir, name), depth + 1)
}

/** The id and folder of a rollout's `session_meta` record. */
async function sessionMeta(file: string): Promise<{ session: string | null; folder: string | null }> {
  const [head] = await headRecords(file, 1)
  const meta = text(head?.type) === 'session_meta' ? head?.payload : undefined
  return { session: filled(meta?.id), folder: filled(meta?.cwd) }
}

class Rollouts implements TranscriptFormat {
  constructor(private readonly dir: string) {}

  async recent(since: number): Promise<Created[]> {
    // Two days: a run that starts just before midnight writes into the next day's folder.
    const found: Created[] = []
    const days = new Set<string>()
    for await (const file of rollouts(this.dir)) {
      days.add(path.dirname(file))
      if (days.size > 2) break
      found.push(...(await createdSince(file, since)))
    }
    return found
  }

  async byId(session: string): Promise<string | null> {
    for await (const file of rollouts(this.dir)) if (file.endsWith(`${session}.jsonl`)) return file
    return null
  }

  about = sessionMeta

  record(v: Json, out: Emit, file: string, offset: number): void {
    record(v, out, `codex@${tagOf(file)}:${offset}`)
  }
}

/** The rollout of a known session. */
export const rolloutOf = (session: string, home: string | null): Promise<string | null> => new Rollouts(sessionsDir(home)).byId(session)

let lastTag = { file: '', tag: '' }

/** A short tag of a rollout for the keys of its records: a run may follow more than one, and their offsets overlap. */
function tagOf(file: string): string {
  if (lastTag.file === file) return lastTag.tag
  // FNV-1a: the keys are saved with the chat, so the tag must never change.
  let hash = 0xcbf29ce484222325n
  for (const byte of Buffer.from(path.basename(file))) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  lastTag = { file, tag: hash.toString(16).padStart(16, '0') }
  return lastTag.tag
}

/** Instructions and environment Codex adds as if the user had said them. */
const ADDED = /^\s*(?:<environment_context>|<user_instructions>|# AGENTS\.md)/

/** Put a record into `out`. `key`: for the records that carry no id of their own, their place in the file. */
export function record(v: Json, out: Emit, key: string | null): void {
  const p = v.payload
  if (!p) return
  if (text(v.type) === 'event_msg') event(v, p, out, key)
  else if (text(v.type) === 'response_item') response(p, out)
}

/** Marks of the lines that may hold a prompt or a reply. */
export const TURNS: Marks = { any: ['"user_message"', '"agent_message"', '"item_completed"'] }

/** The prompt or the reply in a record; null for any other. */
export function said(v: Json): { user: boolean; text: string } | null {
  const p = v.payload
  if (!p || text(v.type) !== 'event_msg') return null
  // Newer builds write finished items in place of `user_message` and `agent_message`.
  const finished = text(p.type) === 'item_completed'
  const kind = (finished ? text(p.item?.type) : text(p.type)).replace('_', '').toLowerCase()
  if (kind !== 'usermessage' && kind !== 'agentmessage') return null
  const words = (finished ? items(p.item?.content).map((part) => text(part?.text)).filter(Boolean).join('\n') : text(p.message)).trim()
  const user = kind === 'usermessage'
  return !words || (user && ADDED.test(words)) ? null : { user, text: words }
}

function event(v: Json, p: Json, out: Emit, key: string | null): void {
  switch (text(p.type)) {
    case 'item_completed':
    case 'user_message':
    case 'agent_message': {
      const turn = said(v)
      const id = filled(p.item?.id)
      const turnKey = id === null ? key : `codex:${id}`
      if (turn?.user) out.prompt(turnKey, turn.text)
      else if (turn) out.reply(turnKey, turn.text)
      return
    }
    case 'agent_reasoning':
      return out.thought(key, text(p.text))
    case 'token_count': {
      const last = p.info?.last_token_usage
      if (!last) return
      const cached = number(last.cached_input_tokens)
      const fresh = Math.max(0, number(last.input_tokens) - cached)
      const window = number(p.info?.model_context_window)
      return out.usage({ model: '', input: fresh, cache_read: cached, cache_write: 0, output: number(last.output_tokens), window })
    }
    case 'turn_aborted':
      out.status(key, t('chat.interrupted'))
      return out.signal({ kind: 'turn_ended' })
    case 'task_complete': {
      // Some failures are told only here.
      const message = filled(p.error?.message) ?? filled(p.error)
      return message === null ? out.signal({ kind: 'turn_ended' }) : failed(v, message, out)
    }
    case 'error':
      return failed(v, filled(p.message) ?? 'Codex reported an error', out)
  }
}

/** A turn that ended in an error, or on a usage limit. */
function failed(v: Json, message: string, out: Emit): void {
  const limit = usageLimit(v, message)
  // The chat's error card comes with the signal: no item here.
  if (!limit) return out.signal({ kind: 'turn_failed', value: message })
  // The turn is over first; the limit then moves the session to another account or waits.
  out.signal({ kind: 'turn_ended' })
  out.signal({ kind: 'usage_limit', value: limit })
}

function usageLimit(v: Json, message: string): UsageLimit | null {
  const info: unknown = v.payload?.codex_error_info
  const named = info === 'usage_limit_exceeded' || (typeof info === 'object' && info !== null && 'usage_limit_exceeded' in info)
  const seen = seconds(v.timestamp) ?? now()
  const limit = errorLimit(message, seen) ?? (named ? { window: null, resets_at: null } : null)
  return limit && stillHolds(limit, seen, now()) ? limit : null
}

function response(p: Json, out: Emit): void {
  switch (text(p.type)) {
    case 'function_call':
    case 'custom_tool_call':
    case 'local_shell_call': {
      const id = filled(p.call_id) ?? text(p.id)
      const name = filled(p.name) ?? (text(p.type) === 'local_shell_call' ? 'shell' : 'tool')
      // JSON text, raw text (a patch) or an object, by the kind of call.
      const args = toolArgs(p.arguments ?? p.input ?? p.action)
      if (name === 'apply_patch') return patch(id, text(args) || text(args?.input) || text(args?.patch), out)
      return out.call(id, name, args)
    }
    case 'function_call_output':
    case 'custom_tool_call_output':
    case 'local_shell_call_output': {
      const { output, ok } = outputOf(p.output)
      return out.result(text(p.call_id), output, ok)
    }
  }
}

function patch(id: string, body: string, out: Emit): void {
  const files = parseApplyPatch(body)
  out.toolCall(id, 'apply_patch', files.map((f) => f.path).join(', '))
  files.forEach((f, i) => out.diff(`diff:${id}:${i}`, f.path, f.hunks))
}

/** Lines newer builds put before a command's output. */
const EXIT = /^(?:Exit code:|Process exited with code) (-?\d+)$/m

/** What a tool printed and whether it worked: JSON text with the exit code, or a few header lines and `Output:`. */
function outputOf(raw: Json | undefined): { output: string; ok: boolean } {
  const packed = typeof raw === 'string' ? parse(raw) : null
  if (packed && typeof packed.output === 'string') return { output: packed.output, ok: number(packed.metadata?.exit_code) === 0 }
  const said = resultText(raw)
  const start = /^Output:\n?/m.exec(said)
  const exit = start && EXIT.exec(said.slice(0, start.index))
  return exit ? { output: said.slice(start.index + start[0].length), ok: Number(exit[1]) === 0 } : { output: said, ok: true }
}
