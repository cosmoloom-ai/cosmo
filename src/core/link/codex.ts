import { randomUUID } from 'node:crypto'
import { t, tf } from '../i18n'
import { newId, now } from '../model'
import type { Permission } from '../providers'
import { filled, items, number, text, type Json } from '../session/json'
import { errorLimit, type UsageLimit } from '../session/limit_text'
import type { StepStatus } from '../session/types'
import { VERSION } from '../version'
import type { Change, Opening } from './adapter'
import { commandText, filesOf, itemKey, showItem } from './codex/items'
import { type Live, withGaps } from './live'
import { RpcAdapter, type RpcError, type RpcId, type RpcState, rpcState } from './rpc'

/** Something Codex asked that waits for an answer. */
interface Asked {
  id: RpcId
  /** How the answer is written. */
  kind: 'decision' | 'permissions' | 'form' | 'questions'
  /** What Cosmo calls it; for questions, each of them. */
  requests: { request: string; question: string; answer: string | null }[]
  /** The permissions it wants. */
  wants: Json | null
}

export interface CodexState extends RpcState {
  tag: string
  thread: string | null
  /** Codex's own record of the session. */
  path: string | null
  ready: boolean
  model: string
  /** What the next turn changes for itself and those after it. */
  next: Record<string, unknown>
  /** A turn was asked for; its id once it runs. */
  starting: boolean
  turn: string | null
  /** The user wants it to end; it has no id yet to end it by. */
  stopping: boolean
  /** The message on its way into the running turn. */
  steering: string | null
  /** Messages for a turn that was asked for and has no id yet. */
  held: string[]
  /** Words that come in, by item. Pieces of an item whose start nobody saw are left out. */
  live: Live
  /** The files of changes not made yet, by item. */
  files: Record<string, string>
  /** The programs this turn runs, by item. */
  programs: Record<string, string>
  asked: Asked[]
  /** When the account's fullest limit resets. */
  resets_at: number | null
}

export const codexState = (): CodexState => ({
  ...rpcState(),
  tag: randomUUID().slice(0, 8),
  thread: null,
  path: null,
  ready: false,
  model: '',
  next: {},
  starting: false,
  turn: null,
  stopping: false,
  steering: null,
  held: [],
  live: {},
  files: {},
  programs: {},
  asked: [],
  resets_at: null
})

/** What Codex may do without asking. Null: as its own settings say. */
function policy(access: Permission): { approvalPolicy: string; approvalsReviewer: string; sandbox: string } | null {
  switch (access) {
    case 'plan':
      return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only' }
    case 'auto':
      return { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write' }
    case 'full':
      return { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access' }
    case 'cli':
    case 'inherit':
      return null
  }
}

/** The same for a turn, which takes the sandbox in another form. */
const SANDBOXES: Record<string, object> = {
  'read-only': { type: 'readOnly', networkAccess: false },
  'workspace-write': { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
  'danger-full-access': { type: 'dangerFullAccess' }
}

const ITEM_PIECES = ['item/agentMessage/delta', 'item/reasoning/summaryTextDelta', 'item/reasoning/textDelta', 'item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'item/plan/delta']

/** How the lines begin that are only pieces of an item. */
export const CODEX_PASSING = ITEM_PIECES.map((method) => `{"method":"${method}"`)

/** Codex's app server: the way its own editor extensions talk with it. */
export class CodexAdapter extends RpcAdapter<CodexState> {
  protected readonly envelope = {}
  private opening: Opening | null = null

  get isOpen(): boolean {
    return this.state.ready
  }

  get inTurn(): boolean {
    return this.state.starting || this.state.turn !== null
  }

  override get record(): string | null {
    return this.state.path
  }

  // ---- what Cosmo wants ----

  open(opening: Opening): void {
    this.opening = opening
    // Without `experimentalApi` it does not let go of what a stopped turn runs.
    this.call('initialize', { clientInfo: { name: 'cosmo', title: 'Cosmo', version: VERSION }, capabilities: { experimentalApi: true } })
  }

  send(words: string): void {
    const { thread: threadId, turn, next, starting, held } = this.state
    const input = [{ type: 'text', text: words, text_elements: [] }]
    if (words === '/compact') this.call('thread/compact/start', { threadId })
    else if (turn !== null) this.call('turn/steer', { threadId, expectedTurnId: turn, input })
    // Codex has not said yet which turn that is. A second one would take the place of the first.
    else if (starting) this.state.held = [...held, words]
    else this.call('turn/start', { threadId, input, ...next })
  }

  private sendHeld(): void {
    const { held } = this.state
    this.state.held = []
    for (const words of held) this.send(words)
  }

  interrupt(): void {
    const { thread: threadId, turn: turnId } = this.state
    if (turnId === null) this.state.stopping = this.state.starting
    else this.call('turn/interrupt', { threadId, turnId })
  }

  answer(request: string, allow: boolean): void {
    const asked = this.find(request)
    if (asked?.kind === 'decision') this.respond(asked.id, { decision: allow ? 'accept' : 'decline' })
    else if (asked?.kind === 'permissions') this.respond(asked.id, { permissions: allow ? asked.wants! : {}, scope: 'turn' })
    else if (asked?.kind === 'form') this.respond(asked.id, { action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null })
  }

  override reply(request: string, words: string | null): void {
    const asked = this.find(request)
    if (!asked) return
    asked.requests.find((one) => one.request === request)!.answer = words ?? ''
    if (asked.requests.some(({ answer }) => answer === null)) return
    this.respond(asked.id, { answers: Object.fromEntries(asked.requests.map(({ question, answer }) => [question, { answers: answer ? [answer] : [] }])) })
  }

  waitsFor = (request: string): boolean => this.find(request) !== undefined

  private find = (request: string): Asked | undefined => this.state.asked.find(({ requests }) => requests.some((one) => one.request === request))

  can({ model, effort }: Change): boolean {
    // Its own default of a model or a level is known at a start only.
    return this.state.ready && model !== null && effort !== null
  }

  change({ model, effort, access }: Change): void {
    const { next } = this.state
    if (model) next.model = model
    if (effort) next.effort = effort
    const allowed = access === undefined ? null : policy(access)
    if (!allowed) return
    const { sandbox, ...rest } = allowed
    Object.assign(next, rest, { sandboxPolicy: SANDBOXES[sandbox] })
  }

  // ---- what Codex answers ----

  protected answered(method: string, result: Json): void {
    const { state } = this
    switch (method) {
      case 'initialize':
        this.notify('initialized', {})
        return this.call('account/read', {})
      case 'account/read':
        if (!result.account && result.requiresOpenaiAuth) return this.unusable('nobody is signed in', true)
        if (this.opening?.folders.length) return this.call('config/read', { cwd: this.opening.cwd })
        return this.enter([])
      case 'config/read': {
        const roots = result.config?.sandbox_workspace_write?.writable_roots
        return this.enter((Array.isArray(roots) ? roots : []) as string[])
      }
      case 'thread/start':
      case 'thread/resume': {
        state.thread = filled(result.thread?.id)
        state.path = filled(result.thread?.path)
        state.model = text(result.model)
        if (state.thread === null) return this.unusable('it opened no thread', false)
        this.out.signal({ kind: 'session_id', value: state.thread })
        state.ready = true
        this.opening = null
        return this.out.signal({ kind: 'ready' })
      }
      case 'turn/start':
        state.next = {}
    }
  }

  protected failed(method: string, { message }: RpcError): void {
    const { state } = this
    switch (method) {
      case 'config/read':
        return this.enter([])
      case 'turn/steer': {
        // The turn was over first.
        const words = state.steering
        state.steering = null
        if (words !== null) this.send(words)
        return
      }
      case 'turn/interrupt':
        return
      case 'turn/start':
        state.starting = false
        this.turnFailed({ message } as unknown as Json)
        return this.sendHeld()
      default:
        if (!state.ready) this.unusable(message, false)
    }
  }

  private unusable(reason: string, sign_in: boolean): void {
    this.out.signal({ kind: 'no_link', reason, sign_in })
  }

  /** `roots`: the folders besides its own that the user lets Codex write to. */
  private enter(roots: string[]): void {
    if (!this.opening) return
    const { cwd, resume, model, effort, access, folders } = this.opening
    const config = {
      ...(folders.length > 0 && { 'sandbox_workspace_write.writable_roots': [...new Set([...roots, ...folders])] }),
      ...(effort && { model_reasoning_effort: effort })
    }
    const place = { cwd, ...(model && { model }), ...policy(access), ...(Object.keys(config).length > 0 && { config }) }
    if (resume === null) this.call('thread/start', place)
    else this.call('thread/resume', { threadId: resume, excludeTurns: true, ...place })
  }

  // ---- turns ----

  protected asking(method: string, params: Json): void {
    const { state } = this
    if (method === 'turn/start') state.starting = true
    else if (method === 'turn/steer') state.steering = text(items(params.input)[0]?.text)
  }

  private turnOver(turn: Json): void {
    const { state } = this
    for (const { requests } of state.asked) for (const { request } of requests) this.out.signal({ kind: 'permission_dropped', request })
    // Codex ends the turn alone: the command it waited for would go on.
    if (text(turn.status) === 'interrupted') for (const processId of Object.values(state.programs)) this.call('thread/backgroundTerminals/terminate', { threadId: state.thread, processId })
    Object.assign(state, { starting: false, turn: null, live: {}, files: {}, programs: {}, asked: [] })
    if (text(turn.status) === 'failed') this.turnFailed(turn.error ?? {})
    else {
      if (text(turn.status) === 'interrupted') this.out.status(`${itemKey(text(turn.id))}:end`, t('chat.interrupted'))
      this.out.signal({ kind: 'turn_ended' })
    }
    this.sendHeld()
  }

  private turnFailed(error: Json): void {
    const limit = this.limitOf(error)
    if (limit) {
      this.out.signal({ kind: 'turn_ended' })
      this.out.signal({ kind: 'usage_limit', value: limit })
    } else {
      const [message, more] = [text(error.message), text(error.additionalDetails)]
      this.out.signal({ kind: 'turn_failed', value: more && !message.includes(more) ? `${message}\n${more}` : message || 'Codex reported an error' })
    }
  }

  private limitOf(error: Json): UsageLimit | null {
    const limit = errorLimit(text(error.message), now())
    if (text(error.codexErrorInfo) !== 'usageLimitExceeded') return limit
    return { window: limit?.window ?? null, resets_at: limit?.resets_at ?? this.state.resets_at }
  }

  // ---- what Codex says ----

  protected notice(method: string, params: Json): void {
    if (method === 'account/rateLimits/updated') return this.limits(params.rateLimits)
    const { state, out } = this
    // Its helpers have threads of their own.
    if (text(params.threadId) !== state.thread) return
    switch (method) {
      case 'turn/started':
        Object.assign(state, { starting: false, turn: text(params.turn?.id) })
        out.signal({ kind: 'turn_started' })
        // What was said for a turn that is to end begins the next one.
        if (state.stopping) this.interrupt()
        else this.sendHeld()
        state.stopping = false
        return
      case 'turn/completed':
        return this.turnOver(params.turn ?? {})
      case 'item/started':
      case 'item/completed':
        return this.item(params.item ?? {}, method === 'item/completed')
      case 'item/agentMessage/delta':
        return this.piece(text(params.itemId), text(params.delta))
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        return this.piece(text(params.itemId), text(params.delta))
      case 'item/reasoning/summaryPartAdded':
        return this.piece(text(params.itemId), '\n\n')
      case 'turn/plan/updated': {
        const steps = items(params.plan).map((one) => ({ text: text(one.step), status: STATUSES[text(one.status)] ?? 'pending' }))
        return out.op({ kind: 'upsert', key: `plan:${text(params.turnId)}`, item: { type: 'plan', steps } })
      }
      case 'thread/tokenUsage/updated': {
        const { last, modelContextWindow } = params.tokenUsage ?? {}
        const cached = number(last?.cachedInputTokens)
        const input = Math.max(0, number(last?.inputTokens) - cached)
        return out.usage({ model: state.model, input, cache_read: cached, cache_write: 0, output: number(last?.outputTokens), window: number(modelContextWindow) })
      }
      case 'thread/name/updated':
        return out.title(text(params.threadName), false)
      case 'serverRequest/resolved':
        return this.dropped(params.requestId as unknown as RpcId)
    }
  }

  private limits(limits: Json | undefined): void {
    const full = [limits?.primary, limits?.secondary].filter((window) => number(window?.usedPercent) >= 100)
    this.state.resets_at = full.length > 0 ? Math.max(...full.map((window) => number(window?.resetsAt))) || null : null
  }

  private item(item: Json, done: boolean): void {
    const { state, out } = this
    const [id, type] = [text(item.id), text(item.type)]
    if (type === 'agentMessage' || type === 'reasoning' || type === 'plan') {
      const thought = type === 'reasoning'
      if (!done) return void (state.live = { ...state.live, [id]: { thought, text: '' } })
      const { [id]: _, ...rest } = state.live
      state.live = rest
      if (!thought) return out.reply(itemKey(id), text(item.text))
      const parts = (item.summary ?? []) as unknown as string[]
      return out.thought(itemKey(id), (parts.length > 0 ? parts : ((item.content ?? []) as unknown as string[])).join('\n\n'))
    }
    if (type === 'userMessage') {
      if (!done) return
      state.steering = null
      out.said(itemKey(id), items(item.content).map((part) => text(part.text)).filter(Boolean).join('\n'))
      return
    }
    if (type === 'contextCompaction' && done) return out.status(itemKey(id), t('link.compacted'))
    if (type === 'fileChange') state.files = { ...state.files, [id]: filesOf(item) }
    if (type === 'commandExecution') {
      const { [id]: _, ...rest } = state.programs
      const program = filled(item.processId)
      state.programs = done || program === null ? rest : { ...rest, [id]: program }
    }
    showItem(out, item, done)
  }

  private piece(id: string, words: string): void {
    const live = this.state.live[id]
    if (!live || (!live.text && !words.trim())) return
    live.text += words
    if (live.thought) this.out.thought(itemKey(id), live.text)
    else this.out.reply(itemKey(id), live.text)
  }

  // ---- what Codex asks ----

  protected asked(id: RpcId, method: string, params: Json): boolean {
    const why = text(params.reason)
    const about = (what: string): string => [why, what].filter(Boolean).join('\n')
    switch (method) {
      case 'item/commandExecution/requestApproval':
        this.permission(id, 'decision', 'shell', about(commandText(params)))
        return true
      case 'item/fileChange/requestApproval':
        this.permission(id, 'decision', 'apply_patch', about(this.state.files[text(params.itemId)] ?? text(params.grantRoot)))
        return true
      case 'item/permissions/requestApproval':
        this.permission(id, 'permissions', 'permissions', about(JSON.stringify(params.permissions)), granted(params.permissions ?? {}))
        return true
      case 'mcpServer/elicitation/request': {
        const name = text(params.serverName)
        const needed = params.requestedSchema?.required
        // A form with fields of its own is nothing to say yes or no to.
        if (Array.isArray(needed) && needed.length > 0) {
          this.out.status(null, tf('link.form_declined', { name }))
          this.respond(id, { action: 'decline', content: null, _meta: null })
        } else this.permission(id, 'form', name, [text(params.message), text(params.url)].filter(Boolean).join('\n'))
        return true
      }
      case 'item/tool/requestUserInput': {
        const questions = items(params.questions)
        const requests = questions.map((one) => ({ request: newId('ask'), question: text(one.id), answer: null }))
        this.state.asked = [...this.state.asked, { id, kind: 'questions', requests, wants: null }]
        questions.forEach((one, i) => {
          const options = items(one.options).map((option) => text(option.label))
          this.out.signal({ kind: 'question_asked', request: requests[i]!.request, text: text(one.question), options })
        })
        return true
      }
      default:
        return false
    }
  }

  private permission(id: RpcId, kind: Asked['kind'], tool: string, detail: string, wants: Json | null = null): void {
    const request = newId('ask')
    this.state.asked = [...this.state.asked, { id, kind, requests: [{ request, question: '', answer: null }], wants }]
    this.out.signal({ kind: 'permission_asked', request, tool, detail, held: true })
  }

  protected responded(id: RpcId, result: Json): void {
    const asked = this.state.asked.find((one) => one.id === id)
    if (!asked) return
    this.state.asked = this.state.asked.filter((one) => one !== asked)
    const allow = text(result.decision) === 'accept' || text(result.action) === 'accept' || Object.keys(result.permissions ?? {}).length > 0
    for (const { request } of asked.requests) this.out.signal({ kind: 'permission_taken', request, allow })
  }

  /** Codex does not wait for this answer any more. */
  private dropped(id: RpcId): void {
    const asked = this.state.asked.find((one) => one.id === id)
    if (!asked) return
    this.state.asked = this.state.asked.filter((one) => one !== asked)
    for (const { request } of asked.requests) this.out.signal({ kind: 'permission_dropped', request })
  }

  override missed(): void {
    this.state.live = withGaps(this.state.live)
  }
}

const STATUSES: Record<string, StepStatus> = { inProgress: 'in_progress', completed: 'completed' }

/** The permissions asked for, without the parts that are not. */
const granted = (wants: Json): Json => Object.fromEntries(Object.entries(wants).filter(([, value]) => value !== null))
