import fs from 'node:fs'
import path from 'node:path'
import { t } from '../i18n'
import { now } from '../model'
import { LineReader } from '../util/line_reader'
import type { Emit } from './emit'
import { filled, items, number, text } from './json'
import type { Json } from './json'
import { claudeLimit, stillHolds } from './limit_text'
import { agentHome } from './locate'
import { Reader } from './reader'
import type { ReaderContext } from './reader'
import type { Marks } from './scan_lines'
import { permissionDetail, resultText } from './tools'
import { ContextUsage, clip } from './types'
import type { ChatItem, Left, Signal } from './types'

// Cosmo starts Claude Code with `--session-id <uuid>`, so that the transcript's place is known from the start, and with
// `--settings <file>`, whose hooks run `cosmo hook claude` and allow `cosmo` commands in every permission mode. The hook
// adds each event to the run's hook log and holds a permission request until the user answers in Cosmo. The chat comes
// from the transcript (`~/.claude/projects/<folder>/<session>.jsonl`), status and permission requests from the log.

/** Claude's own folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export const configDir = (): string => agentHome(null, 'CLAUDE_CONFIG_DIR', '.claude')

/** Claude's name for a project folder: every character but ASCII letters and digits is a dash. */
export function encodeProject(cwd: string): string {
  const dir = cwd.replace(/^\\\\\?\\/, '').replaceAll('\\', '/')
  return (/^\/$|:\/$/.test(dir) ? dir : dir.replace(/\/+$/, '')).replace(/[^a-zA-Z0-9]/g, '-')
}

/** Where Claude writes the transcript of `session` started in `cwd`. `home`: Claude's own folder, or that of an account. */
export function transcriptPathIn(home: string, cwd: string, session: string): string {
  return path.join(home, 'projects', encodeProject(cwd), `${session}.jsonl`)
}

/** The hook events about a tool (they take a matcher), and all that Cosmo listens to. */
const TOOL_EVENTS = ['PostToolUse', 'PostToolUseFailure', 'PermissionRequest']
/** Each of them starts a program every time: only what the transcript does not say, or says too late. */
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', ...TOOL_EVENTS, 'Stop', 'StopFailure']

const slashes = (p: string): string => p.replaceAll('\\', '/')

/** What Claude may do in every run without asking, and the folders besides its own. The user's own settings and hooks still apply. */
export const permissions = (extraDirs: readonly string[]): object => ({ permissions: { allow: ['Bash(cosmo:*)', 'mcp__cosmo'], additionalDirectories: extraDirs.map(slashes) } })

/** Claude's tools that do nothing in Cosmo or that Cosmo has its own way for: showing findings, waking itself up, scripts that start agents. */
const SPARE = ['Workflow', 'ScheduleWakeup', 'ReportFindings', 'SavePlugin']
/** What one that was handed a piece of work does not do besides: hand it on, move to another folder, plan for later. */
const SPARE_FOR_HELPERS = ['Agent', 'SendMessage', 'ListAgents', 'EnterWorktree', 'ExitWorktree', 'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger', 'PushNotification']

/** And what one does not do that is only to look. */
const SPARE_FOR_LOOKING = ['Edit', 'Write', 'NotebookEdit']

/** The arguments that leave these tools out: every request of a session pays for the description of each. Not when the user chose the tools. */
export function withoutSpareTools(does: 'leads' | 'helps' | 'looks', given: readonly string[]): string[] {
  if (given.some((arg) => /^--(allowed-?tools|disallowed-?tools|tools)(=|$)/i.test(arg))) return []
  return [`--disallowedTools=${[...SPARE, ...(does === 'leads' ? [] : SPARE_FOR_HELPERS), ...(does === 'looks' ? SPARE_FOR_LOOKING : [])].join(',')}`]
}

const CACHE_TIME = 'CLAUDE_CODE_PROMPT_CACHE_TTL'

/**
 * For one that was handed a piece of work: what it said is kept for five minutes between its requests and not for an hour, as Claude does it
 * for agents it starts itself. It works without a pause, and an hour costs 60 % more to write. Not when the user chose a time. `home`: the
 * folder of its account; null: Claude's own.
 */
export function shortCache(env: readonly (readonly [string, string])[], home: string | null): [string, string][] {
  const given = [CACHE_TIME, 'FORCE_PROMPT_CACHING_5M', 'ENABLE_PROMPT_CACHING_1H'].some((name) => env.some(([known]) => known === name) || process.env[name])
  if (given) return []
  try {
    if ((JSON.parse(fs.readFileSync(path.join(home ?? configDir(), 'settings.json'), 'utf8')) as { promptCacheTtl?: unknown }).promptCacheTtl !== undefined) return []
  } catch {
    // No settings.
  }
  return [[CACHE_TIME, '5m']]
}

/** The settings file Claude gets for one run in its terminal: with the hooks by which it tells what it does. */
export function settings(cosmoExe: string, holdSecs: number, extraDirs: readonly string[]): object {
  // Forward slashes, and quotes where needed: Git Bash, cmd and sh all run it.
  const exe = slashes(cosmoExe)
  const command = `${exe.includes(' ') ? `"${exe}"` : exe} hook claude`
  const hooks = HOOK_EVENTS.map((event) => {
    // The permission hook may wait for the user; the others return at once.
    const hook = { type: 'command', command, timeout: event === 'PermissionRequest' ? holdSecs + 30 : 30 }
    return [event, [{ hooks: [hook], ...(TOOL_EVENTS.includes(event) && { matcher: '*' }) }]]
  })
  return { ...permissions(extraDirs), hooks: Object.fromEntries(hooks) }
}

/** What the permission hook prints for an answer (null: Claude asks in its own dialog). */
export function permissionReply(allow: boolean | null): string {
  if (allow === null) return '{}'
  const decision = allow ? { behavior: 'allow' } : { behavior: 'deny', message: 'The user denied this in Cosmo. Do not retry it; choose another way or ask.' }
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } })
}

const MAX_HOOK_INPUT = 8000

/** A hook's payload as it goes into the hook log: a tool's response can be huge, and the transcript has it. */
export function trimPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const { tool_response: _, ...rest } = payload
  const input = JSON.stringify(rest.tool_input) ?? ''
  return input.length > MAX_HOOK_INPUT ? { ...rest, tool_input: { summary: clip(input, MAX_HOOK_INPUT) } } : rest
}

/** The card of a permission request that waits for an answer. */
export function permissionItem(request: string, tool: string, detail: string): ChatItem {
  return { type: 'permission_request', id: request, tool, detail, state: 'pending' }
}

/** Follows the hook log and the transcript of one Claude session. */
export class ClaudeReader extends Reader {
  private readonly hooks: LineReader | null
  private lines: LineReader | null = null
  private session: string | null

  constructor(private readonly ctx: ReaderContext) {
    super()
    // What an earlier process of the run logged is done with.
    this.hooks = ctx.hooks === null ? null : new LineReader(ctx.hooks, ctx.hooks_read ?? fs.statSync(ctx.hooks, { throwIfNoEntry: false })?.size ?? 0)
    this.session = ctx.session
    if (ctx.source !== null) this.lines = new LineReader(ctx.source, ctx.offset)
  }

  position(): [file: string | null, offset: number] {
    return [this.lines?.file ?? null, this.lines?.offset ?? 0]
  }

  protected async look(): Promise<void> {
    // The log first: when it says that a turn is over, the transcript has all of the turn.
    if (this.hooks) {
      this.watch(this.hooks.file)
      await this.readNew(this.hooks, (event) => this.hook(event))
    }
    if (!this.lines && this.session !== null) this.lines = new LineReader(transcriptPathIn(this.ctx.home ?? configDir(), this.ctx.cwd, this.session))
    if (!this.lines) return
    this.watch(this.lines.file)
    await this.readNew(this.lines, (v) => {
      record(v, this.out)
      const hit = claudeLimit(v, now())
      if (hit && stillHolds(hit.limit, hit.at, now())) this.out.signal({ kind: 'usage_limit', value: hit.limit })
    })
  }

  private hook(event: Json): void {
    const session = filled(event.session_id)
    if (session !== null && session !== this.session) {
      this.session = session
      this.out.signal({ kind: 'session_id', value: session })
    }
    const transcript = filled(event.transcript_path)
    if (transcript !== null && transcript !== this.lines?.file) {
      if (this.lines) this.unwatch(this.lines.file)
      this.lines = new LineReader(transcript)
      this.out.signal({ kind: 'source_path', value: transcript })
    }
    const signal = hookSignal(event)
    if (signal) this.out.signal(signal)
  }
}

/** Work of its own that goes on when Claude's turn is over: it begins a turn by itself when that is done. */
const HELPERS = new Set(['subagent', 'workflow', 'cloud session'])

function goingOn(tasks: readonly Json[]): Left {
  const those = (wanted: (type: string) => boolean): string[] => tasks.filter((one) => wanted(text(one.type))).map((one) => text(one.description) || text(one.command))
  return { helpers: those((type) => HELPERS.has(type)), commands: those((type) => type === 'shell').map((title) => ({ title, pid: null })) }
}

/** What a hook event means for the session. */
export function hookSignal(event: Json): Signal | null {
  const request = filled(event.cosmo_request)
  const tool = filled(event.tool_name) ?? 'tool'
  switch (text(event.hook_event_name)) {
    // Claude is past its own first screens (folder trust, sign-in).
    case 'SessionStart':
      return { kind: 'ready' }
    case 'UserPromptSubmit':
      return { kind: 'turn_started', ...(filled(event.prompt) && { text: text(event.prompt) }) }
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return { kind: 'tool_finished', tool, detail: permissionDetail(tool, event.tool_input) }
    case 'Stop':
      return { kind: 'turn_ended', left: goingOn(items(event.background_tasks)) }
    case 'StopFailure':
      // `error` is only the kind of error (`authentication_failed`).
      return { kind: 'turn_failed', value: filled(event.last_assistant_message) ?? filled(event.error_details) ?? filled(event.error) ?? 'Claude stopped with an error' }
    case 'PermissionRequest':
      if (request === null) return null
      return { kind: 'permission_asked', request, tool, detail: permissionDetail(tool, event.tool_input), held: (event.cosmo_held as unknown) === true }
    case 'CosmoPermissionTaken':
      return request === null ? null : { kind: 'permission_taken', request }
    case 'CosmoPermissionReleased':
      return request === null ? null : { kind: 'permission_released', request }
    default:
      return null
  }
}

/** Put a record of a session's transcript into `out`. Its subagents' records are not its chat. */
export function record(v: Json, out: Emit): void {
  if (!v.isSidechain) anyRecord(v, out)
}

/** The same for a subagent's own transcript. Claude's notes to itself are not chat. */
export function anyRecord(v: Json, out: Emit): void {
  if (v.isMeta) return
  const uuid = text(v.uuid)
  const key = (i: number, part: string): string | null => (uuid ? `c:${uuid}:${i}:${part}` : null)
  const content = v.message?.content
  switch (text(v.type)) {
    case 'ai-title':
      return out.title(text(v.aiTitle), false)
    case 'custom-title':
      return out.title(text(v.customTitle) || text(v.title), true)
    case 'attachment': {
      // What is typed in the middle of a turn comes into the conversation as this; so does what other programs tell the agent.
      const { attachment } = v
      if (text(attachment?.type) !== 'queued_command' || attachment?.isMeta || (filled(attachment?.origin?.kind) ?? 'human') !== 'human') return
      return typed(text(attachment?.prompt) || items(attachment?.prompt).map((part) => text(part?.text)).filter(Boolean).join('\n'), key(0, 'u'), out)
    }
    case 'user':
      if (typeof content === 'string') return typed(content, key(0, 'u'), out)
      items(content).forEach((block, i) => {
        if (text(block?.type) === 'text') typed(text(block?.text), key(i, 'u'), out)
        else if (text(block?.type) === 'tool_result') out.result(text(block?.tool_use_id), resultText(block?.content), !block?.is_error)
      })
      return
    case 'assistant': {
      // What the API answered instead of Claude.
      if (v.isApiErrorMessage) return items(content).forEach((block, i) => out.failure(key(i, 't'), text(block?.text)))
      const usage = usageOf(v)
      if (usage) out.usage(usage)
      items(content).forEach((block, i) => {
        switch (text(block?.type)) {
          case 'text':
            if (text(block?.text).trim() !== '(no content)') out.reply(key(i, 't'), text(block?.text))
            break
          case 'thinking':
            out.thought(key(i, 'th'), text(block?.thinking))
            break
          case 'tool_use':
            out.call(text(block?.id), text(block?.name) || 'tool', block?.input)
        }
      })
    }
  }
}

/** Slash and shell commands, what they print, and notes Claude Code adds are not chat. */
const NOT_TYPED = /^(?:<(?:command-|local-command-|bash-|system-reminder|task-notification)|Caveat:)/
const INTERRUPTED = '[Request interrupted'

function typed(words: string, key: string | null, out: Emit): void {
  const said = words.trim()
  if (said.startsWith(INTERRUPTED)) {
    out.status(key, t('chat.interrupted'))
    // No hook tells of this end. The next turn's start stands in another file and may have been read before.
    out.signal({ kind: 'interrupted' })
  } else if (!NOT_TYPED.test(said)) {
    // The hook log tells when the turn starts.
    out.said(key, said)
  }
}

/** Marks of the lines that may hold a prompt or a reply, and of those that are a tool's output. */
export const TURNS: Marks = { any: ['"user"', '"assistant"'], none: '"tool_use_id"' }

/** The prompt or the reply in a record; null for any other. */
export function said(v: Json): { user: boolean; text: string } | null {
  const user = text(v.type) === 'user'
  if (v.isMeta || (!user && text(v.type) !== 'assistant')) return null
  const { content } = v.message ?? {}
  const blocks = items(content).filter((block) => text(block?.type) === 'text')
  const words = (text(content) || blocks.map((block) => text(block.text)).join('\n')).trim()
  return !words || (user && (NOT_TYPED.test(words) || words.startsWith(INTERRUPTED))) ? null : { user, text: words }
}

/** The context an assistant record says its request took. */
export function usageOf(v: Json): ContextUsage | null {
  const usage = v.message?.usage
  const used: ContextUsage = {
    model: text(v.message?.model),
    input: number(usage?.input_tokens),
    cache_read: number(usage?.cache_read_input_tokens),
    cache_write: number(usage?.cache_creation_input_tokens),
    output: number(usage?.output_tokens),
    window: 0
  }
  // Replies Claude Code writes itself (errors, limits) carry no real usage.
  return ContextUsage.used(used) > 0 && !used.model.startsWith('<') ? used : null
}
