import * as bus from '../bus'
import { Envelope } from '../bus'
import * as coordinator from '../coordinator'
import { t } from '../i18n'
import * as inbox from '../inbox'
import { InboxItem } from '../inbox'
import { newId } from '../model'
import { AgentKind } from '../providers'
import { askItem, type PermissionState } from '../session'
import { oneLine } from '../session/types'
import { permissionItem } from '../session/claude'
import type { Deadlines } from './deadlines'
import { since, type OpenRequest, type Run } from './run'
import type { Sessions } from './sessions'

/** The agent's prompt for a request comes up within this after its hook let go, and is gone when it was not there for so long. */
const PROMPT_COMES_MS = 3000
const PROMPT_GONE_MS = 1500

/** For a reviewer that wants its plan approved. */
const NO_PLAN = 'You review the work of another agent: there is no plan to approve. Give your answer now with `cosmo done "why it is good"`, or `cosmo done --failed "what to fix"`. That changes nothing in the project, so you can run it in plan mode.'

/** Replies that mean "allow"; anything else is a no. */
const ALLOW = /^\s*(?:allow(?:ed)?|approved?|yes|y|ok(?:ay)?|go ahead)(?![\p{L}\p{N}'’-])/iu

export const isAllow = (reply: string): boolean => ALLOW.test(reply)

const closedState = (approval: boolean, reply: string): PermissionState => (!approval ? 'answered' : isAllow(reply) ? 'allowed' : 'denied')

/**
 * What agents wait for the user with: permission requests and questions. Each is a card in the chat and an item in the Inbox; an
 * answer to either (or in the agent's terminal, or by its coordinator) settles both.
 */
export class Permissions {
  constructor(private readonly sessions: Sessions) {}

  // ---- permission requests ----

  /** A new request: a card, and an approval in the Inbox. */
  ask(run: Run, request: string, tool: string, detail: string, held: boolean): void {
    const { sessions } = this
    const { proc, info } = run
    if (proc.requests.some((r) => r.request === request)) return
    // A reviewer is in plan mode so that it writes nothing. That it wants to leave it is no question to the user.
    if (tool === 'ExitPlanMode' && info.mission?.reviews && proc.link) return proc.link.answer(request, false, NO_PLAN)
    sessions.say(run, permissionItem(request, tool, detail))
    const [first = ''] = detail.split(/\r?\n/)
    const item = sessions.toInbox(run, { ...InboxItem.new_('approval', run.label, `${tool}: ${first}`, detail), permission: request })
    proc.requests.push(openRequest(request, tool, detail, item.id, held))
    sessions.setState(run, 'waiting')
    sessions.fire('inbox_new', { run_id: run.id })

    const parent = sessions.get(info.parent)
    if (!sessions.config.coordinators_approve || !parent?.live) return
    // The session that started this one may answer, too.
    const text = coordinator.message(`${info.role} (${AgentKind.label(info.agent)})`, tool, detail, coordinator.promptId(run.id, request))
    sessions.deliver(parent, { ...Envelope.new_('send', info.role, text), from_run: run.id, to: parent.id })
  }

  /** Allow once or deny, by card or Inbox item. The card says "allowed" or "denied" only once the agent took it. */
  answer(run: Run, request: string, allow: boolean): void {
    const { sessions } = this
    const open = run.proc.requests.find((r) => r.request === request)
    if (!open || open.answer !== null) throw new Error(t('permission.answered_before'))
    open.answer = allow
    open.gone_at = null
    const { link } = run.proc
    if (open.held && !link) bus.writeDecision(sessions.ws.store, run.id, request, allow)
    run.chat.setPermission(request, allow ? 'allowing' : 'denying')
    this.closeItem(open, allow ? t('permission.allowed_once') : t('permission.denied'))
    link?.answer(request, allow)
    sessions.wake(run)
  }

  /** The hook, or the connected agent, took the answer. `given`: what it was, if it did not come from here. */
  taken(run: Run, request: string, given: boolean | null = null): void {
    const open = run.proc.requests.find((r) => r.request === request)
    const answer = open?.answer ?? given
    if (open && answer !== null) this.close(run, open, answer ? 'allowed' : 'denied')
  }

  /** A connected agent does not wait for this answer any more. */
  dropped(run: Run, request: string): void {
    const open = run.proc.requests.find((r) => r.request === request)
    if (open) return this.close(run, open, 'expired')
    const items = inbox.load(this.sessions.ws.store).filter((item) => item.ref_id === request && run.proc.asks.has(item.id))
    for (const { id } of items) {
      run.proc.asks.delete(id)
      run.chat.setAsk(id, 'expired', null)
      this.sessions.changeInbox((store) => inbox.update(store, id, (item) => void (item.state = 'archived')))
    }
    this.sessions.wake(run)
  }

  /** The hook let a request go: the agent shows its own prompt now, which takes keys. An answer it did not wait for goes there, too. */
  released(run: Run, request: string): void {
    const open = run.proc.requests.find((r) => r.request === request)
    if (!open) return
    open.held = false
    open.gone_at = null
    if (open.answer !== null) bus.takeDecision(this.sessions.ws.store, run.id, request)
  }

  /** A tool ran, so its request was allowed. One the hook still holds is about another call. */
  toolRan(run: Run, tool: string, detail: string): void {
    const open = run.proc.requests.find((r) => r.tool === tool && r.detail === detail && !r.held)
    if (open) this.close(run, open, open.answer ? 'allowed' : 'answered')
  }

  /** The agent moved on: nothing it asked is open any more. */
  settleAll(run: Run): void {
    for (const open of [...run.proc.requests]) this.settle(run, open)
  }

  /**
   * Whether the agent's own prompt is on its screen (`shows`): the answer to it is typed there, and once the prompt is gone the request is
   * settled. An agent asks one thing at a time, in the order of its requests. Without a prompt nothing is typed: the keys would go
   * somewhere else, and the card says that it was answered in the terminal.
   */
  follow(run: Run, shows: boolean, due: Deadlines): void {
    const { proc } = run
    const open = proc.requests.find((r) => !r.held)
    if (!open) return
    open.shown ||= shows
    open.gone_at = shows ? null : (open.gone_at ?? performance.now())
    if (open.typed_at !== null) {
      // The next prompt may come up at once, in the place of this one.
      if (!shows || due.passed(since(open.typed_at), PROMPT_GONE_MS)) this.settle(run, open)
    } else if (shows && open.answer !== null) {
      const { allow, deny } = run.abilities
      proc.running?.write(open.answer ? allow : deny)
      open.typed_at = performance.now()
      due.passed(0, PROMPT_GONE_MS)
    } else if (open.gone_at !== null && (open.shown || open.answer !== null)) {
      if (due.passed(since(open.gone_at), open.shown ? PROMPT_GONE_MS : PROMPT_COMES_MS)) this.settle(run, open)
    }
  }

  private settle(run: Run, open: OpenRequest): void {
    this.close(run, open, open.typed_at === null ? 'answered' : open.answer ? 'allowed' : 'denied')
  }

  private close(run: Run, open: OpenRequest, state: PermissionState): void {
    run.proc.requests = run.proc.requests.filter((r) => r !== open)
    // The prompt stays on the screen a moment longer: that is no new one.
    run.proc.shows_prompt = null
    run.chat.setPermission(open.request, state)
    this.closeItem(open, t(state === 'expired' ? 'permission.no_longer' : 'permission.in_terminal'))
    this.sessions.wake(run)
  }

  private closeItem(open: OpenRequest, reply: string): void {
    const { item: id } = open
    if (id === null) return
    open.item = null
    const waits = (item: InboxItem): boolean => item.id === id && item.state === 'open'
    this.sessions.changeInbox((store) => inbox.updateWhere(store, waits, (item) => Object.assign(item, { state: 'answered', reply })))
  }

  /** Take the answers coordinators gave to requests still open; the first answer wins. */
  takeCoordinatorAnswers(): void {
    const { sessions } = this
    const { store } = sessions.ws
    if (!sessions.config.coordinators_approve) return
    for (const run of sessions.live()) {
      for (const { request, answer } of run.proc.requests) {
        const decision = answer === null ? coordinator.take(store, run.id, request) : null
        if (!decision) continue
        this.answer(run, request, decision.allow)
        const why = decision.reason.trim()
        if (decision.allow || !why) continue
        sessions.deliver(run, { ...Envelope.new_('send', decision.by, `Your permission request was denied: ${why}`), to: run.id })
      }
    }
  }

  // ---- questions ----

  /** A connected agent asks with its own tool for questions; its choices become the card's. */
  asks(run: Run, request: string, text: string, options: readonly string[]): void {
    const body = [text, ...options.map((option) => `- ${oneLine(option, 200)}`)].join('\n')
    this.question(run, { ...Envelope.new_('ask', run.info.role, body), id: request, from_run: run.id })
  }

  /** An agent asks through `cosmo ask`. */
  question(run: Run | null, message: Envelope): void {
    const { sessions } = this
    const kind = message.approval ? 'approval' : 'question'
    const item = sessions.toInbox(run, {
      ...InboxItem.new_(kind, run?.label ?? message.from_role, firstLine(message.body), message.body),
      run_id: message.from_run,
      ref_id: message.id
    })
    if (run) {
      sessions.say(run, askItem(item.id, message.body, message.approval))
      run.proc.asks.add(item.id)
      if (run.live) sessions.setState(run, 'waiting')
    }
    sessions.fire('inbox_new', {})
  }

  /** The user answers an Inbox item (or its card). For a permission request, words that mean yes allow it; all others deny it. */
  answerItem(id: string, reply: string): void {
    const { sessions } = this
    const { store } = sessions.ws
    const waiting = inbox.load(store).find((i) => i.id === id)
    if (waiting?.permission && waiting.run_id) return this.answer(sessions.need(waiting.run_id), waiting.permission, isAllow(reply))
    const item = inbox.update(store, id, (i) => {
      i.state = 'answered'
      i.reply = reply
    })
    sessions.ws.events.bump('inbox')
    const run = sessions.get(item?.run_id)
    if (!item || !run) return
    const { link } = run.proc
    const isLinks = item.ref_id !== null && link?.waitsFor(item.ref_id) === true
    if (!isLinks) sessions.deliver(run, { ...Envelope.new_('reply', 'user', reply), reply_to: item.ref_id })
    const approval = item.kind === 'approval'
    run.proc.asks.delete(id)
    run.chat.setAsk(id, closedState(approval, reply), reply)
    // The answer to a question reads as the user's message; an approval's settled card says enough.
    if (!approval) sessions.say(run, { type: 'message', from: 'you', text: reply.trim() })
    if (isLinks) link.reply(item.ref_id!, reply)
    this.sessions.wake(run)
  }

  /** The Inbox changed: what was answered or put away there holds its run no longer. */
  reconcile(): void {
    const holding = [...this.sessions.live()].filter((run) => run.proc.asksUser)
    if (holding.length === 0) return
    const items = new Map(inbox.load(this.sessions.ws.store).map((item) => [item.id, item]))
    const isOpen = (id: string): boolean => items.get(id)?.state === 'open'
    for (const run of holding) {
      for (const open of run.proc.requests) if (open.item !== null && !isOpen(open.item)) open.item = null
      const closed = [...run.proc.asks].filter((id) => !isOpen(id))
      for (const id of closed) {
        const item = items.get(id)
        const reply = item?.reply ?? null
        run.proc.asks.delete(id)
        // Without a reply it was archived or deleted.
        run.chat.setAsk(id, reply === null ? 'expired' : closedState(item?.kind === 'approval', reply), reply)
        if (item?.ref_id && run.proc.link?.waitsFor(item.ref_id)) run.proc.link.reply(item.ref_id, reply)
      }
      if (closed.length > 0) this.sessions.wake(run)
    }
  }

  // ---- ends ----

  /** The agent is gone: nobody waits for an answer any more. A question stays in the Inbox, for the agent to find when it comes back. */
  expire(run: Run): void {
    const { proc } = run
    if (proc.requests.length > 0) this.archive((id) => id === run.id)
    proc.requests = []
    proc.asks.clear()
    run.chat.settleAll('expired')
  }

  /** The same for the agents that ended together with the last Cosmo. */
  expireGone(): void {
    const { sessions } = this
    if (inbox.load(sessions.ws.store).some((item) => isRequest(item))) this.archive((id) => !sessions.get(id)?.live)
  }

  private archive(gone: (run: string) => boolean): void {
    this.sessions.changeInbox((store) =>
      inbox.updateWhere(store, (item) => isRequest(item) && gone(item.run_id!), (item) => void (item.state = 'archived'))
    )
  }

  /** Cosmo comes back to an agent that kept running: it still waits for what was open. */
  restore(run: Run): void {
    const { proc, chat } = run
    const open = new Map(
      inbox
        .load(this.sessions.ws.store)
        .filter((item) => item.state === 'open' && item.run_id === run.id)
        .map((item) => [item.permission ?? item.id, item])
    )
    // While the hook holds a request, the agent's own prompt is not on its screen.
    const held = !proc.term?.asks()
    for (const { id, tool, detail, state } of chat.openPermissions()) {
      const item = open.get(id)
      const answer = state === 'pending' ? null : state === 'allowing'
      if (item || answer !== null) proc.requests.push({ ...openRequest(id, tool, detail, item?.id ?? null, held), answer })
      else chat.setPermission(id, 'expired')
    }
    for (const id of chat.pendingAsks()) {
      if (open.has(id)) proc.asks.add(id)
      else chat.setAsk(id, 'expired', null)
    }
  }
}

const openRequest = (request: string, tool: string, detail: string, item: string | null, held: boolean): OpenRequest => ({
  request, tool, detail, item, held, answer: null, typed_at: null, shown: false, gone_at: null
})

const isRequest = (item: InboxItem): boolean => item.permission !== null && item.state === 'open' && item.run_id !== null

/** A title from what an agent wrote. */
export const firstLine = (text: string): string => [...(text.split(/\r?\n/)[0] ?? '')].slice(0, 90).join('')

/** The id of a card for a prompt only the agent's screen shows. */
export const screenRequest = (): string => newId('screen')
