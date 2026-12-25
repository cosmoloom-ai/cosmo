import { randomUUID } from 'node:crypto'
import { t, tf } from '../i18n'
import { newId, now } from '../model'
import type { Permission } from '../providers'
import { filled, items, number, text, type Json } from '../session/json'
import { errorLimit } from '../session/limit_text'
import type { LeftCommand, PlanStep, StepStatus } from '../session/types'
import { VERSION } from '../version'
import { modeFor, modelFor, type OptionKind, optionsFrom, type SessionOption } from './acp/options'
import { type AcpTool, detail, isOwnTool, leftBy, outputOf, showChanges, subject, toolWith } from './acp/tools'
import { costSoFar, turnCost, turnTokens } from './acp/usage'
import type { Change, Opening } from './adapter'
import { RpcAdapter, type RpcError, type RpcId, type RpcState, rpcState } from './rpc'

/** The agent waits for a sign-in. */
const NOT_SIGNED_IN = -32000

/** An agent's own word for what its helpers do: the protocol has none. Asked for, one of them (OpenCode) tells it. */
const HELPERS_TOLD = 'opencode/child-session-updates'
const HELPER_TELLS = 'opencode/session/child_update'
/** The protocol has no place for rules. Antigravity has one, and it opens the instructions of MCP servers only when it looks for one of their tools. */
const rulesFor = (rules: string): object => ({ antigravity: { systemPrompt: { append: rules } } })
/** Commands left running that are remembered. */
const COMMANDS = 20

/** A question of the agent's that waits for an answer. */
interface Asked {
  /** What Cosmo calls it, and the agent. */
  request: string
  id: RpcId
  /** The choices that mean yes and no; null: it is a question with choices of its own. */
  allow: string | null
  deny: string | null
  options: [name: string, id: string][]
}

export interface AcpState extends RpcState {
  /** What is said in this process gets keys that no other has. */
  tag: string
  session: string | null
  ready: boolean
  can: { resume: boolean; load: boolean; folders: boolean; http: boolean }
  options: SessionOption[]
  /** The mode it had at first, and what the catalogue calls the others. */
  own_mode: string | null
  modes: Opening['modes']
  /** Options still to be set, one after the other, and the one the agent is told of now. */
  wishes: [kind: OptionKind, value: string][]
  setting: [kind: OptionKind, value: string] | null
  access: Permission
  /** Cosmo's own server is among its servers. */
  own_server: boolean
  turn: boolean
  turns: number
  /** It began this turn by itself, since something it left running is done. */
  own: boolean
  /** What its helpers do, by their session. */
  helpers: Record<string, string>
  /** One of them ended in a turn that Cosmo began: it goes on by itself when that is over. */
  owed: boolean
  commands: LeftCommand[]
  /** The message it was sent and has not shown that it took. */
  sent: string | null
  /** The text that comes in now. */
  block: { key: string; thought: boolean; message: string | null; text: string } | null
  blocks: number
  tools: Record<string, AcpTool>
  asked: Asked[]
  /** What it says the conversation cost so far, in USD. */
  cost: number | null
}

export const acpState = (): AcpState => ({
  ...rpcState(),
  tag: randomUUID().slice(0, 8),
  session: null,
  ready: false,
  can: { resume: false, load: false, folders: false, http: false },
  options: [],
  own_mode: null,
  modes: {},
  wishes: [],
  setting: null,
  access: 'cli',
  own_server: false,
  turn: false,
  turns: 0,
  own: false,
  helpers: {},
  owed: false,
  commands: [],
  sent: null,
  block: null,
  blocks: 0,
  tools: {},
  asked: [],
  cost: null
})

/** The Agent Client Protocol (ACP, version 1), which many agents speak by themselves. */
export class AcpAdapter extends RpcAdapter<AcpState> {
  protected readonly envelope = { jsonrpc: '2.0' }
  private opening: Opening | null = null

  get isOpen(): boolean {
    return this.state.ready
  }

  get inTurn(): boolean {
    return this.state.turn
  }

  override get helpers(): readonly string[] {
    return Object.values(this.state.helpers)
  }

  override get leftRunning(): readonly LeftCommand[] {
    return this.state.commands
  }

  override get endsQuietly(): boolean {
    const { own, tools, asked } = this.state
    return own && asked.length === 0 && Object.keys(tools).length === 0
  }

  override wentQuiet(): void {
    if (this.endsQuietly) this.turnOver('')
  }

  // ---- what Cosmo wants ----

  open(opening: Opening): void {
    this.opening = opening
    Object.assign(this.state, { access: opening.access, modes: opening.modes, own_server: opening.own_server })
    // Cosmo reads and writes no files for the agent, and runs no commands: it does that itself, by its own settings.
    const clientCapabilities = { fs: { readTextFile: false, writeTextFile: false }, terminal: false, _meta: { [HELPERS_TOLD]: true } }
    this.call('initialize', { protocolVersion: 1, clientCapabilities, clientInfo: { name: 'cosmo', title: 'Cosmo', version: VERSION } })
  }

  send(words: string): void {
    this.call('session/prompt', { sessionId: this.state.session, prompt: [{ type: 'text', text: words }] })
  }

  interrupt(): void {
    // The protocol wants every open question answered first.
    for (const { id } of this.state.asked) this.respond(id, { outcome: { outcome: 'cancelled' } })
    this.notify('session/cancel', { sessionId: this.state.session })
  }

  answer(request: string, allow: boolean): void {
    const asked = this.state.asked.find((one) => one.request === request)
    if (asked) this.choose(asked, allow ? asked.allow : asked.deny)
  }

  override reply(request: string, words: string | null): void {
    const asked = this.state.asked.find((one) => one.request === request)
    if (asked) this.choose(asked, asked.options.find(([name]) => name === words)?.[1] ?? null)
  }

  private choose({ id }: Asked, optionId: string | null): void {
    this.respond(id, { outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId } })
  }

  waitsFor = (request: string): boolean => this.state.asked.some((one) => one.request === request)

  can({ model, effort, access }: Change): boolean {
    if (!this.state.ready) return false
    return (!model || this.option('model') !== undefined) && (!effort || this.option('effort') !== undefined) && (access === undefined || access === 'full' || this.mode(access) !== null)
  }

  change(change: Change): void {
    this.wish(change)
    this.fulfil()
  }

  // ---- options ----

  private option(kind: OptionKind): SessionOption | undefined {
    return this.state.options.find((one) => one.kind === kind)
  }

  private mode(access: Permission): string | null {
    const mode = this.option('mode')
    if (!mode) return null
    return access === 'cli' || access === 'inherit' ? this.state.own_mode : modeFor(access, mode, this.state.modes)
  }

  private wish({ model, effort, access }: Change): void {
    const { state } = this
    const offered = this.option('model')
    const picked = model && offered ? modelFor(model, offered, this.option('effort')) : null
    const level = effort || picked?.level
    if (model) state.wishes.push(['model', picked?.value ?? model])
    if (level) state.wishes.push(['effort', level])
    if (access === undefined) return
    // Without a mode for "everything", Cosmo says yes to each question itself.
    state.access = access
    const mode = this.mode(access)
    if (mode !== null) state.wishes.push(['mode', mode])
  }

  /** Set the next option; the first message goes once all are. */
  private fulfil(): void {
    const { state } = this
    if (state.setting) return
    for (let wish = state.wishes.shift(); wish; wish = state.wishes.shift()) {
      const [kind, value] = wish
      const option = this.option(kind)
      if (!option) this.out.status(null, t(`link.no_${kind}`))
      else if (option.value !== value) return this.set(option, value)
    }
    if (!state.ready) this.begin()
  }

  private set({ kind, id }: SessionOption, value: string): void {
    const { session: sessionId } = this.state
    this.state.setting = [kind, value]
    if (id !== null) this.call('session/set_config_option', { sessionId, configId: id, value })
    else if (kind === 'model') this.call('session/set_model', { sessionId, modelId: value })
    else this.call('session/set_mode', { sessionId, modeId: value })
  }

  private begin(): void {
    this.state.ready = true
    this.opening = null
    this.out.signal({ kind: 'ready' })
  }

  // ---- what the agent answers ----

  protected answered(method: string, result: Json): void {
    const { state } = this
    switch (method) {
      case 'initialize': {
        const can = result.agentCapabilities
        const session = can?.sessionCapabilities
        state.can = { resume: Boolean(session?.resume), load: Boolean(can?.loadSession), folders: Boolean(session?.additionalDirectories), http: Boolean(can?.mcpCapabilities?.http) }
        return this.enter()
      }
      case 'session/new':
      case 'session/resume':
      case 'session/load':
        state.session = filled(result.sessionId) ?? this.opening?.resume ?? null
        if (state.session === null) return this.unusable('it opened no session', false)
        this.out.signal({ kind: 'session_id', value: state.session })
        state.options = optionsFrom(result, [])
        state.own_mode = this.option('mode')?.value ?? null
        if (this.opening) this.wish(this.opening)
        return this.fulfil()
      case 'session/set_config_option':
      case 'session/set_model':
      case 'session/set_mode': {
        const [kind, value] = state.setting ?? []
        state.setting = null
        state.options = optionsFrom(result, state.options.map((one) => (one.kind === kind ? { ...one, value: value! } : one)))
        return this.fulfil()
      }
      case 'session/prompt':
        this.used(result)
        return this.turnOver(text(result.stopReason))
    }
  }

  protected failed(method: string, error: RpcError): void {
    const why = messageOf(error)
    switch (method) {
      case 'initialize':
      case 'session/new':
      case 'session/resume':
      case 'session/load':
        return this.unusable(why, error.code === NOT_SIGNED_IN)
      case 'session/prompt':
        return this.turnFailed(why)
      default:
        this.state.setting = null
        this.out.status(null, tf('link.not_set', { error: why }))
        return this.fulfil()
    }
  }

  private unusable(reason: string, sign_in: boolean): void {
    this.out.signal({ kind: 'no_link', reason, sign_in })
  }

  /** Open the session: the earlier one where there is one, else a new one. */
  private enter(): void {
    const { can } = this.state
    if (!this.opening) return
    const { cwd, resume, folders, servers, rules } = this.opening
    const mcpServers = servers.map((one) => {
      if (!('url' in one)) return one
      const { program, ...byUrl } = one
      return can.http ? byUrl : program
    })
    const place = { cwd, mcpServers, ...(can.folders && folders.length > 0 && { additionalDirectories: folders }), ...(rules !== null && { _meta: rulesFor(rules) }) }
    if (resume === null) this.call('session/new', place)
    else if (can.resume) this.call('session/resume', { sessionId: resume, ...place })
    else if (can.load) this.call('session/load', { sessionId: resume, ...place })
    else this.unusable('it cannot go on with a session', false)
  }

  // ---- turns ----

  protected asking(method: string, params: Json): void {
    if (method === 'session/cancel') return this.stopped()
    if (method === 'session/prompt') this.turnStarts(false, text(items(params.prompt)[0]?.text))
  }

  private turnStarts(own: boolean, sent: string | null): void {
    const { state } = this
    Object.assign(state, { turn: true, turns: state.turns + 1, own, owed: false, sent, block: null })
    this.out.signal({ kind: 'turn_started' })
  }

  /** The agent answers a stop with the end of the turn, but only of one that Cosmo began. */
  private stopped(): void {
    const { state } = this
    const goesOn = Object.keys(state.helpers).length > 0
    Object.assign(state, { helpers: {}, owed: false })
    if (state.own) return this.turnOver('cancelled')
    if (state.turn || !goesOn) return
    this.out.status(this.key(), t('chat.interrupted'))
    this.out.signal({ kind: 'interrupted' })
  }

  /** It works on the message it was sent. */
  private took(): void {
    const { state } = this
    if (state.sent !== null) this.out.said(this.key(), state.sent)
    state.sent = null
  }

  private key = (): string => `acp:${this.state.tag}:${++this.state.blocks}`

  private endTurn(): void {
    this.took()
    for (const { request } of this.state.asked) this.out.signal({ kind: 'permission_dropped', request })
    Object.assign(this.state, { turn: false, own: false, block: null, tools: {}, asked: [] })
  }

  /** What the turn used, where the agent says it. */
  private used(result: Json): void {
    const { tag, turns, cost } = this.state
    const tokens = turnTokens(result)
    if (!tokens) return
    const model = this.option('model')?.value ?? 'unknown'
    this.out.signal({ kind: 'turn_used', turn: `${tag}:${turns}`, model, tokens, cost: turnCost(result) ?? (cost === null ? null : { usd: cost, of: 'conversation' }) })
  }

  private turnOver(reason: string): void {
    this.endTurn()
    if (reason === 'cancelled') this.out.status(this.key(), t('chat.interrupted'))
    else if (reason === 'refusal') this.out.failure(this.key(), t('link.refused'))
    else if (reason === 'max_tokens' || reason === 'max_turn_requests') this.out.status(this.key(), t('link.cut_short'))
    this.out.signal({ kind: 'turn_ended' })
    if (this.state.owed) this.turnStarts(true, null)
  }

  private turnFailed(why: string): void {
    this.endTurn()
    const limit = errorLimit(why, now())
    if (!limit) return this.out.signal({ kind: 'turn_failed', value: why })
    this.out.signal({ kind: 'turn_ended' })
    this.out.signal({ kind: 'usage_limit', value: limit })
  }

  // ---- what the agent says ----

  protected notice(method: string, params: Json): void {
    const { sessionId, update } = params
    if (method === HELPER_TELLS && text(params.rootSessionId) === this.state.session) return this.ofHelper(params)
    // What its own helpers say is not this conversation, and what was said earlier is in the chat.
    if (method !== 'session/update' || !update || text(sessionId) !== this.state.session || this.awaits('session/load')) return
    const { state } = this
    const kind = text(update.sessionUpdate)
    // It speaks without having been asked. Without something left running, that is only the rest of what it said before.
    if (!state.turn && state.commands.length > 0 && SPEAKS.has(kind)) this.turnStarts(true, null)
    switch (kind) {
      case 'agent_message_chunk':
        return this.words(update, false)
      case 'agent_thought_chunk':
        return this.words(update, true)
      case 'tool_call':
        state.block = null
        return this.tool(update)
      case 'tool_call_update':
        return this.tool(update)
      case 'plan':
        return this.out.op({ kind: 'upsert', key: `plan:${state.tag}:${state.turns}`, item: { type: 'plan', steps: items(update.entries).map(step) } })
      case 'usage_update':
        state.cost = costSoFar(update) ?? state.cost
        if (number(update.used) === 0) return
        return this.out.usage({
          model: this.option('model')?.value ?? '', input: number(update.used), cache_read: 0, cache_write: 0, output: 0, window: number(update.size)
        })
      case 'available_commands_update':
        return this.offers(items(update.availableCommands), (one) => text(one.input?.hint))
      case 'session_info_update':
        return this.out.title(text(update.title), false)
      case 'config_option_update':
        state.options = optionsFrom(update, state.options)
        return
      case 'current_mode_update':
        state.options = state.options.map((one) => (one.kind === 'mode' ? { ...one, value: text(update.currentModeId) } : one))
    }
  }

  /** Its helpers work on when its turn is over. When one is done, it begins a turn for that by itself. */
  private ofHelper({ type, status, childSessionId, depth, title }: Json): void {
    if (text(type) !== 'status') return
    const { state } = this
    const { [text(childSessionId)]: known, ...others } = state.helpers
    if (AT_WORK.has(text(status))) return void (state.helpers = { ...others, [text(childSessionId)]: filled(title) ?? known ?? 'subagent' })
    state.helpers = others
    // The helper of a helper is that one's to hear of.
    if (known === undefined || number(depth) > 1) return
    if (state.turn && !state.own) state.owed = true
    else if (!state.turn) this.turnStarts(true, null)
  }

  private words(update: Json, thought: boolean): void {
    const { state } = this
    const said = text(update.content?.text)
    if (!said) return
    this.took()
    const message = filled(update.messageId)
    if (state.block?.thought !== thought || state.block.message !== message) state.block = { key: this.key(), thought, message, text: '' }
    state.block.text += said
    if (thought) this.out.thought(state.block.key, state.block.text)
    else this.out.reply(state.block.key, state.block.text)
  }

  private tool(update: Json): void {
    const { state, out } = this
    this.took()
    const given = text(update.toolCallId)
    // Some agents count their calls anew in every process.
    const id = `${state.tag}.${given}`
    const status = text(update.status)
    const isOver = status === 'completed' || status === 'failed'
    if (isOver && !state.tools[given] && text(update.sessionUpdate) === 'tool_call_update') return
    const tool = toolWith(state.tools[given], update)
    out.toolCall(id, tool.name, subject(tool))
    if (status !== 'failed') showChanges(out, id, tool, update)
    if (!isOver) return void (state.tools = { ...state.tools, [given]: tool })
    out.result(id, outputOf(update), status === 'completed')
    const left = leftBy(tool, update)
    if (left) state.commands = [...state.commands, left].slice(-COMMANDS)
    const { [given]: _, ...rest } = state.tools
    state.tools = rest
  }

  protected asked(id: RpcId, method: string, params: Json): boolean {
    if (method !== 'session/request_permission') return false
    const { state } = this
    const call = params.toolCall ?? {}
    const isOwn = text(params.sessionId) === state.session
    if (isOwn && filled(call.toolCallId)) this.tool({ ...call, status: 'pending' as unknown as Json })
    const tool = toolWith(state.tools[text(call.toolCallId)], call)

    const options = items(params.options)
    const pick = (...kinds: string[]): string | null => filled(kinds.map((kind) => options.find((one) => text(one.kind) === kind)?.optionId).find(Boolean))
    const [allow, deny] = [pick('allow_once', 'allow_always'), pick('reject_once', 'reject_always')]
    const asked: Asked = { request: newId('ask'), id, allow, deny, options: options.map((one) => [text(one.name), text(one.optionId)]) }
    state.asked = [...state.asked, asked]
    if (allow === null || deny === null) {
      const names = asked.options.map(([name]) => name)
      this.out.signal({ kind: 'question_asked', request: asked.request, text: tool.title || detail(tool), options: names })
    } else if (state.access === 'full' || (state.own_server && isOwnTool(call))) this.choose(asked, allow)
    else this.out.signal({ kind: 'permission_asked', request: asked.request, tool: tool.name, detail: detail(tool), held: true })
    return true
  }

  protected responded(id: RpcId, result: Json): void {
    const { state } = this
    const asked = state.asked.find((one) => one.id === id)
    if (!asked) return
    state.asked = state.asked.filter((one) => one !== asked)
    const chosen = filled(result.outcome?.optionId)
    if (chosen === null) this.out.signal({ kind: 'permission_dropped', request: asked.request })
    else this.out.signal({ kind: 'permission_taken', request: asked.request, allow: chosen === asked.allow })
  }
}

/** What the agent says in a turn. */
const SPEAKS = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call'])
/** States of a helper that is not done. */
const AT_WORK = new Set(['created', 'running'])
const STATUSES: Record<string, StepStatus> = { in_progress: 'in_progress', completed: 'completed' }
const step = (entry: Json): PlanStep => ({ text: text(entry.content), status: STATUSES[text(entry.status)] ?? 'pending' })

/** What went wrong, with what the agent says besides ("Internal error" alone tells nothing). */
function messageOf({ message, data }: RpcError): string {
  const more = text(data) || text(data?.message) || text(data?.details) || text(data?.error)
  if (!more || message.includes(more)) return message || 'error'
  return message && !/^internal error$/i.test(message) ? `${message}: ${more}` : more
}
