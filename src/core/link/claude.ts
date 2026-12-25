import { randomUUID } from 'node:crypto'
import { t, tf } from '../i18n'
import { newId, now } from '../model'
import type { Permission } from '../providers'
import { anyRecord, permissionReply, usageOf } from '../session/claude'
import { filled, items, number, text, type Json } from '../session/json'
import { claudeLimit, errorLimit, type UsageLimit } from '../session/limit_text'
import { permissionDetail } from '../session/tools'
import type { LeftCommand } from '../session/types'
import { Adapter, type Change, type Opening } from './adapter'
import { type Live, withGaps } from './live'

/** Something Claude asked that waits for an answer. */
interface Asked {
  /** Claude's name for the request; Cosmo uses it, too. */
  id: string
  /** What the tool is called with: an answer gives it back. */
  input: Json
  /** A subagent asks: it may still wait when the turn is over. */
  apart: boolean
  /** For questions: each of them, and what the user said. */
  questions: { request: string; question: string; answer: string | null }[]
}

/** What Claude has in the background: a helper of its own, or a command. */
interface Helper {
  id: string
  /** What it does, in a few words. */
  title: string
  /** Another helper started it, and hears of its end. */
  inner: boolean
}

export interface ClaudeState {
  /** How many requests Cosmo made. */
  calls: number
  /** What Cosmo asked for and Claude has not answered, by the request's name. */
  open: Record<string, string>
  session: string | null
  ready: boolean
  turn: boolean
  /** The reply that comes in, and how many of its blocks are whole. */
  message: string | null
  whole: number
  /** The blocks of it that come in now. */
  live: Live
  /** The context window of its model, as it said last. */
  window: number
  asked: Asked[]
  /** The limit it said it is on. */
  limit: UsageLimit | null
  /** The user knows that this session runs on an API key. */
  told_key: boolean
  /** It wrote something in this turn. */
  spoke: boolean
  /** It is meant to judge by itself what is safe. Not every account, model and company has that mode. */
  judges: boolean
  helpers: Helper[]
  /** The commands it left running. */
  commands: Helper[]
  /** One of all these ended, and Claude has not been told: it begins a turn for that, or hears of it in the one that runs. */
  owed: boolean
}

export const claudeState = (): ClaudeState => ({
  calls: 0, open: {}, session: null, ready: false, turn: false, message: null, whole: 0, live: {}, window: 0, asked: [], limit: null, told_key: false,
  spoke: false, judges: false, helpers: [], commands: [], owed: false
})

/** How the lines begin that are only pieces of a reply. */
export const CLAUDE_PASSING = ['{"type":"stream_event"']

/** What works by itself. Claude hears when it is done, as it does of a command left running; but that may be a server, which never is. */
const HELPERS = new Set(['local_agent', 'remote_agent', 'local_workflow'])
const COMMAND = 'local_bash'

const MODES: Record<Permission, string> = { cli: 'default', inherit: 'default', plan: 'plan', auto: 'auto', full: 'bypassPermissions' }

/** The words Claude gets for a no, the same as from the hook. */
const DENIED = text((JSON.parse(permissionReply(false)) as Json).hookSpecificOutput?.decision?.message)

/** Claude Code without its terminal: messages in and out as JSON, the way Anthropic's own editor extensions run it. */
export class ClaudeAdapter extends Adapter<ClaudeState> {
  get isOpen(): boolean {
    return this.state.ready
  }

  get inTurn(): boolean {
    return this.state.turn
  }

  override get helpers(): readonly string[] {
    return this.state.helpers.map(({ title }) => title)
  }

  override get leftRunning(): readonly LeftCommand[] {
    return this.state.commands.map(({ title }) => ({ title, pid: null }))
  }

  override get goesOn(): boolean {
    return this.state.owed
  }

  // ---- what Cosmo wants ----

  open({ own_key, access }: Opening): void {
    // Its arguments said the rest.
    Object.assign(this.state, { told_key: own_key, judges: access === 'auto' })
    this.request({ subtype: 'initialize' })
  }

  send(words: string): void {
    this.say({ type: 'user', uuid: randomUUID(), session_id: '', parent_tool_use_id: null, message: { role: 'user', content: words } })
  }

  interrupt(): void {
    this.request({ subtype: 'interrupt' })
  }

  answer(request: string, allow: boolean, why = DENIED): void {
    const asked = this.state.asked.find((one) => one.id === request)
    if (asked) this.respond(asked.id, allow ? { behavior: 'allow', updatedInput: asked.input } : { behavior: 'deny', message: why })
  }

  override reply(request: string, words: string | null): void {
    const asked = this.state.asked.find(({ questions }) => questions.some((one) => one.request === request))
    if (!asked) return
    asked.questions.find((one) => one.request === request)!.answer = words ?? ''
    if (asked.questions.some(({ answer }) => answer === null)) return
    const answers = Object.fromEntries(asked.questions.filter(({ answer }) => answer).map(({ question, answer }) => [question, answer]))
    if (Object.keys(answers).length > 0) this.respond(asked.id, { behavior: 'allow', updatedInput: { ...asked.input, answers } })
    else this.respond(asked.id, { behavior: 'deny', message: 'The user did not answer. Decide yourself, or go on without it.' })
  }

  waitsFor = (request: string): boolean => this.state.asked.some((one) => requestsOf(one).includes(request))

  can({ access }: Change): boolean {
    // It asks nothing only when it was started so.
    return this.state.ready && access !== 'full'
  }

  change({ model, effort, access }: Change): void {
    if (model !== undefined) this.request({ subtype: 'set_model', ...(model && { model }) })
    if (effort !== undefined) this.request({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } })
    if (access === undefined) return
    this.state.judges = access === 'auto'
    this.request({ subtype: 'set_permission_mode', mode: MODES[access] })
  }

  /** Where that mode is missing it would ask before every edit: then it asks before commands only. */
  private judgesNot(): void {
    this.state.judges = false
    this.request({ subtype: 'set_permission_mode', mode: 'acceptEdits' })
  }

  private request(request: { subtype: string; [more: string]: unknown }): void {
    this.say({ type: 'control_request', request_id: `cosmo-${this.state.calls + 1}`, request })
  }

  private respond(id: string, response: object): void {
    this.say({ type: 'control_response', response: { subtype: 'success', request_id: id, response } })
  }

  protected said({ type, request_id, request, response }: Json): void {
    const { state } = this
    if (text(type) === 'user') this.turnStarts()
    else if (text(type) === 'control_request') {
      state.calls++
      state.open = { ...state.open, [text(request_id)]: text(request?.subtype) }
    } else if (text(type) === 'control_response') {
      const asked = this.take(text(response?.request_id))
      if (!asked) return
      const allow = text(response?.response?.behavior) === 'allow'
      for (const request of requestsOf(asked)) this.out.signal({ kind: 'permission_taken', request, allow })
    }
  }

  /** The request waits no more. */
  private take(id: string): Asked | undefined {
    const asked = this.state.asked.find((one) => one.id === id)
    this.state.asked = this.state.asked.filter((one) => one !== asked)
    return asked
  }

  // ---- what Claude says ----

  heard(message: Json): void {
    const { out } = this
    // What its subagents say is not this conversation.
    const isOwn = !message.parent_tool_use_id
    switch (text(message.type)) {
      case 'control_response':
        return this.answered(message.response ?? {})
      case 'control_request':
        return this.asked(text(message.request_id), message.request ?? {})
      case 'control_cancel_request': {
        const asked = this.take(text(message.request_id))
        if (asked) for (const request of requestsOf(asked)) out.signal({ kind: 'permission_dropped', request })
        return
      }
      case 'system':
        return this.system(message)
      case 'stream_event':
        return isOwn ? this.piece(message.event ?? {}) : undefined
      case 'user':
        if (!isOwn) return
        if (text(message.message?.content).startsWith('<task-notification>')) this.state.owed = false
        return message.isSynthetic ? undefined : anyRecord(message, out)
      case 'assistant':
        return isOwn ? this.block(message) : undefined
      case 'rate_limit_event': {
        const { status, resetsAt, rateLimitType } = message.rate_limit_info ?? {}
        const window = text(rateLimitType).startsWith('seven_day') ? 'weekly' : 'session'
        this.state.limit = text(status) === 'rejected' ? { window, resets_at: number(resetsAt) || null } : null
        return
      }
      case 'result':
        return this.turnOver(message)
    }
  }

  private answered({ request_id, subtype, response, error }: Json): void {
    const { state } = this
    const { [text(request_id)]: asked, ...rest } = state.open
    if (asked === undefined) return
    state.open = rest
    const failed = text(subtype) === 'error'
    if (asked === 'initialize') {
      // Names that begin so are for its own use.
      this.offers(items(response?.commands).filter((one) => !text(one.name).startsWith('__')), (one) => text(one.argumentHint))
      return this.opened(failed ? text(error) : null, response?.account ?? {})
    }
    if (failed && asked === 'set_permission_mode' && state.judges) return this.judgesNot()
    if (asked === 'interrupt') return this.stopped()
    if (failed) this.out.status(null, tf('link.not_set', { error: text(error) }))
  }

  /** A stop ends the helpers, too, and Claude begins no turn for them. Without a turn that runs nothing else says that it is over. */
  private stopped(): void {
    const { state, out } = this
    if (state.owed && !state.turn) {
      out.status(null, t('chat.interrupted'))
      out.signal({ kind: 'interrupted' })
    }
    state.owed = false
  }

  private opened(problem: string | null, account: Json): void {
    const nobody = text(account.tokenSource) === 'none' && text(account.apiProvider) === 'firstParty' && !filled(account.apiKeySource)
    if (problem !== null || nobody) return this.out.signal({ kind: 'no_link', reason: problem ?? 'nobody is signed in', sign_in: nobody })
    this.state.ready = true
    this.out.signal({ kind: 'ready' })
  }

  private system(message: Json): void {
    const { state, out } = this
    switch (text(message.subtype)) {
      case 'init': {
        // It stands at the start of every turn, also of one that Claude begins by itself when something in the background ended.
        const session = filled(message.session_id)
        if (session !== null && session !== state.session) out.signal({ kind: 'session_id', value: session })
        state.session = session
        if (state.judges && text(message.permissionMode) === 'default') this.judgesNot()
        const key = filled(message.apiKeySource)
        if (key !== null && key !== 'none' && !state.told_key) {
          out.status(null, tf('link.on_api_key', { source: key }))
          state.told_key = true
        }
        return this.turnStarts()
      }
      case 'compact_boundary':
        return out.status(`c:${text(message.uuid)}:0:s`, t('link.compacted'))
      case 'background_tasks_changed':
        return this.goingOn(items(message.tasks))
    }
  }

  /** All that runs in the background now. */
  private goingOn(tasks: readonly Json[]): void {
    const { state } = this
    const those = (wanted: (type: string) => boolean): Helper[] => tasks.filter((one) => wanted(text(one.task_type)) && !one.ambient)
      .map((one) => ({ id: text(one.task_id), title: text(one.description), inner: filled(one.parent_task_id) !== null }))
    const [helpers, commands] = [those((type) => HELPERS.has(type)), those((type) => type === COMMAND).filter(({ inner }) => !inner)]
    const now = new Set([...helpers, ...commands].map(({ id }) => id))
    state.owed ||= [...state.helpers, ...state.commands].some(({ id, inner }) => !inner && !now.has(id))
    Object.assign(state, { helpers, commands })
  }

  private turnStarts(): void {
    if (this.state.turn) return
    Object.assign(this.state, { turn: true, spoke: false, owed: false })
    this.out.signal({ kind: 'turn_started' })
  }

  private piece(event: Json): void {
    const { state, out } = this
    const index = number(event.index)
    switch (text(event.type)) {
      case 'message_start':
        Object.assign(state, { message: text(event.message?.id), whole: 0, live: {} })
        return
      case 'content_block_start': {
        const type = text(event.content_block?.type)
        if (type === 'text' || type === 'thinking') state.live = { ...state.live, [index]: { thought: type === 'thinking', text: '' } }
        return
      }
      case 'content_block_delta': {
        const live = state.live[index]
        const words = text(event.delta?.text) || text(event.delta?.thinking)
        if (!live || !words) return
        live.text += words
        if (live.thought) out.thought(this.liveKey(index), live.text)
        else out.reply(this.liveKey(index), live.text)
      }
    }
  }

  private liveKey = (index: number): string => `live:${this.state.message}:${index}`

  /** One whole block of a reply, as Claude's own record of the session has it. */
  private block(message: Json): void {
    const { state, out } = this
    const reply = text(message.message?.id)
    if (reply !== state.message) Object.assign(state, { message: reply, whole: 0, live: {} })
    items(message.message?.content).forEach((block, i) => {
      const part = text(block.type) === 'thinking' ? 'th' : 't'
      out.op({ kind: 'rekey', from: this.liveKey(state.whole), to: `c:${text(message.uuid)}:${i}:${part}` })
      const { [state.whole]: _, ...rest } = state.live
      state.live = rest
      state.whole++
      state.spoke ||= part === 't'
    })
    // An error means that the API answered in Claude's place.
    const failed = Boolean(filled(message.error))
    if (failed) state.limit = claudeLimit(message, now())?.limit ?? state.limit
    anyRecord(failed ? { ...message, isApiErrorMessage: true as unknown as Json } : message, out)
    const usage = usageOf(message)
    if (usage && state.window > 0) out.usage({ ...usage, window: state.window })
  }

  private turnOver(result: Json): void {
    const { state, out } = this
    const over = state.asked.filter((one) => !one.apart)
    for (const asked of over) for (const request of requestsOf(asked)) out.signal({ kind: 'permission_dropped', request })
    state.window = Math.max(0, ...Object.values(result.modelUsage ?? {}).map((one) => number(one?.contextWindow))) || state.window
    const { limit } = state
    Object.assign(state, { turn: false, live: {}, asked: state.asked.filter((one) => one.apart), limit: null })
    const wasStopped = text(result.terminal_reason).startsWith('aborted')
    // Some commands answer only here.
    if (!result.is_error && !state.spoke) out.reply(`c:${text(result.uuid)}:0:t`, text(result.result))
    if (!result.is_error || wasStopped) return out.signal({ kind: 'turn_ended' })
    const errors = (Array.isArray(result.errors) ? result.errors : []) as unknown as string[]
    const why = filled(result.result) ?? filled(errors.join('\n')) ?? 'Claude stopped with an error'
    const hit = limit ?? errorLimit(why, now())
    if (!hit) return out.signal({ kind: 'turn_failed', value: why })
    out.signal({ kind: 'turn_ended' })
    out.signal({ kind: 'usage_limit', value: hit })
  }

  // ---- what Claude asks ----

  private asked(id: string, request: Json): void {
    if (text(request.subtype) !== 'can_use_tool') {
      return this.say({ type: 'control_response', response: { subtype: 'error', request_id: id, error: `Cosmo does not know ${text(request.subtype)}` } })
    }
    const { state, out } = this
    const [tool, input] = [text(request.tool_name), request.input ?? {}]
    const apart = filled(request.agent_id) !== null
    if (tool === 'AskUserQuestion') {
      const list = items(input.questions)
      const questions = list.map((one) => ({ request: newId('ask'), question: text(one.question), answer: null }))
      state.asked = [...state.asked, { id, input, apart, questions }]
      list.forEach((one, i) => {
        const options = items(one.options).map((option) => text(option.label))
        out.signal({ kind: 'question_asked', request: questions[i]!.request, text: text(one.question), options })
      })
      return
    }
    state.asked = [...state.asked, { id, input, apart, questions: [] }]
    const detail = tool === 'ExitPlanMode' ? text(input.plan) : permissionDetail(tool, input)
    out.signal({ kind: 'permission_asked', request: id, tool, detail, held: true })
  }

  override missed(): void {
    this.state.live = withGaps(this.state.live)
  }
}

const requestsOf = ({ id, questions }: Asked): string[] => (questions.length > 0 ? questions.map((one) => one.request) : [id])
