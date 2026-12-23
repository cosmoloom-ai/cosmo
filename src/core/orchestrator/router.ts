import fs from 'node:fs'
import path from 'node:path'
import * as bus from '../bus'
import type { Envelope } from '../bus'
import * as groups from '../groups'
import { t, tf } from '../i18n'
import { InboxItem } from '../inbox'
import { AgentKind, Permission } from '../providers'
import { Crew, Seat } from '../crew'
import { logWarn, writeAtomic } from '../store'
import { reason } from '../util/paths'
import { coalesce } from '../util/timing'
import { watchTree } from '../util/watch_tree'
import type { Launcher } from './launch'
import { firstLine, type Permissions } from './permissions'
import { closeTask, report } from './reports'
import type { Run } from './run'
import type { Sessions } from './sessions'
import { agentByName } from './agent_name'
import { RunSpec } from './types'

/** Past a `cosmo wait`'s own timeout, this long before it counts as gone (its start, the way of its message). */
const WAIT_GRACE_MS = 10_000

/** After a change in the bus folder the outbox is read within this. */
const READ_WITHIN_MS = 20

/** Routes what agents post with the `cosmo` command: the outbox is one file all of them append to. */
export class Router {
  private offset: number
  private stopWatching: (() => void) | null = null
  /** How far the outbox was routed when a window closed and left its agents running: `<offset> <Unix milliseconds>`. */
  private readonly left: string

  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher,
    private readonly permissions: Permissions
  ) {
    this.offset = bus.outboxLen(sessions.ws.store)
    this.left = path.join(sessions.ws.store.busDir(), 'outbox.left')
  }

  /**
   * Route what is posted from now on, and what the agents that kept running posted while no window was open. `kept`: their run ids,
   * with when their records were written; another app that has had the workspace open since has routed those messages.
   */
  start(kept: ReadonlyMap<string, number>): void {
    const { store } = this.sessions.ws
    this.catchUp(kept)
    fs.mkdirSync(store.busDir(), { recursive: true })
    const read = coalesce(() => this.look(), 0, READ_WITHIN_MS)
    const stop = watchTree(store.busDir(), {
      changed: (rel) => {
        if (rel === 'outbox.jsonl' || rel.includes('.coord')) read()
      },
      lost: read,
      skip: (rel) => rel.includes('.decisions')
    })
    this.stopWatching = () => {
      stop()
      read.cancel()
    }
  }

  close(): void {
    this.stopWatching?.()
    this.stopWatching = null
  }

  /** The window has closed and agents go on: what they post waits for the next one. Call it once their records are written. */
  leave(): void {
    writeAtomic(this.left, `${this.offset} ${Date.now()}`)
  }

  /** Whatever may be waiting: the watcher tells at once, the clock makes sure. */
  look(): void {
    this.drain()
    this.permissions.takeCoordinatorAnswers()
  }

  /** Route what was posted since the last time. */
  drain(): void {
    const { store } = this.sessions.ws
    const [messages, next] = bus.readOutbox(store, this.offset)
    this.offset = messages.length > 0 ? bus.compactOutbox(store, next) : next
    messages.forEach((message) => this.route(message))
  }

  private catchUp(kept: ReadonlyMap<string, number>): void {
    if (!fs.existsSync(this.left)) return
    const [offset = NaN, at = 0] = fs.readFileSync(this.left, 'utf8').split(' ').map(Number)
    fs.rmSync(this.left, { force: true })
    if (Number.isNaN(offset)) return
    const [messages] = bus.readOutbox(this.sessions.ws.store, offset)
    for (const message of messages) if ((kept.get(message.from_run ?? '') ?? Infinity) <= at) this.route(message)
  }

  private route(message: Envelope): void {
    try {
      const sender = this.sessions.get(message.from_run)
      this.act(message, sender)
      if (sender) this.sessions.wake(sender)
    } catch (e) {
      logWarn(`message ${message.id} (${message.kind}): ${reason(e)}`)
    }
  }

  private act(message: Envelope, sender: Run | null): void {
    // An agent that runs `cosmo …` is past its start-up screens.
    if (sender?.live) this.sessions.ready(sender)
    switch (message.kind) {
      case 'ask':
        return this.permissions.question(sender, message)
      case 'status':
        if (sender?.live) sender.proc.wait_until = waitUntil(message.body)
        return
      case 'done':
        return this.done(message, sender)
      case 'send':
        return this.send(message, sender)
      case 'spawn':
        return this.spawn(message.to ?? '', message, sender)
      case 'reply':
        return
    }
  }

  /** An agent reported. Its turn goes on until it ends by itself, and its terminal stays open. */
  private done(message: Envelope, sender: Run | null): void {
    const { sessions } = this
    if (!sender) return void sessions.toInbox(null, InboxItem.new_(message.failed ? 'error' : 'report', message.from_role, t('inbox.report'), message.body))
    const said = { ok: !message.failed, text: message.body.trim() }
    report(sessions, sender, message.body, said.ok)
    if (said.ok) closeTask(sessions, sender)
    sessions.say(sender, { type: 'done', summary: said.text, ok: said.ok })
    sessions.announce('report', { id: sender.id, ...said })
  }

  private send(message: Envelope, sender: Run | null): void {
    const { sessions } = this
    const to = message.to ?? 'user'
    if (to === 'user') return this.tellUser('report', message, sender, firstLine(message.body))
    if (groups.isGroup(to)) {
      const targets = [...sessions.live()].filter((run) => groups.matches(to, member(run), message.from_run, sender?.info.crew_id ?? null))
      if (targets.length === 0) this.tellUser('error', message, null, tf('inbox.nobody_matches', { to }))
      for (const run of targets) sessions.deliver(run, message)
      return
    }
    const target = this.recipient(to, sender)
    if (target) sessions.deliver(target, message)
    // Nobody with that role runs: one starts, if the crew has the seat.
    else this.spawn(to, message, sender)
  }

  private tellUser(kind: 'report' | 'error', message: Envelope, sender: Run | null, title: string): void {
    const item = InboxItem.new_(kind, sender?.label ?? message.from_role, title, message.body)
    this.sessions.toInbox(null, { ...item, run_id: message.from_run })
  }

  /** The live run `to` names: its id, or a role in the sender's crew. */
  private recipient(to: string, sender: Run | null): Run | null {
    const named = this.sessions.get(to)
    if (named?.live) return named
    const role = to.toLowerCase()
    const crew = sender?.info.crew_id ?? null
    return [...this.sessions.live()].find(({ info }) => info.role.toLowerCase() === role && (crew === null || info.crew_id === crew)) ?? null
  }

  /** Start a helper: a member of the sender's crew, or an agent by its name. It never gets more permission than its sender has. */
  private spawn(to: string, message: Envelope, sender: Run | null): void {
    const { sessions } = this
    const crew = sender && sessions.crewOf(sender.spec)
    const allowed = sender?.spec.seat.permission ?? Permission.default()
    const member = crew && Crew.seat(crew, to)
    const agent = agentByName(to)
    if (!member && !agent) return this.tellUser('error', message, null, tf('inbox.unknown_recipient', { to }))
    const seat = member ? { ...Crew.effective(crew, member) } : { ...Seat.default(), role: to, agent: agent!, permission: allowed }
    seat.permission = Permission.clampTo(seat.permission, allowed === 'inherit' ? 'cli' : allowed)

    const title = [...firstLine(message.body)].slice(0, 80).join('')
    if (sender) sessions.note(sender, tf('chat.started_member', { to, title }))
    this.launcher.start({
      ...RunSpec.default(),
      title,
      prompt: `${message.body}\n\nWhen finished, report with \`cosmo done "<summary>"\` (\`cosmo done --failed "<why>"\` when you could not do it).`,
      seat,
      crew_id: sender?.info.crew_id ?? null,
      task_id: sender?.info.task_id ?? null,
      placement: 'main',
      cwd: sender && crew?.workplace !== 'worktree' ? sender.info.cwd : null,
      parent: message.from_run
    })
  }
}

/** What `cosmo status` says: `waiting [secs]` is an agent blocked in `cosmo wait`, for so long at most; anything else, it goes on. */
function waitUntil(body: string): number | null {
  const [word, secs] = body.trim().split(/\s+/)
  if (word !== 'waiting') return null
  return secs && /^\d+$/.test(secs) ? performance.now() + Number(secs) * 1000 + WAIT_GRACE_MS : Infinity
}

const member = ({ info }: Run): groups.Member => ({
  id: info.id,
  agent_id: info.agent,
  agent_label: AgentKind.label(info.agent),
  live: true,
  idle: info.state === 'idle',
  cwd: info.cwd,
  branch: info.branch,
  crew: info.crew_id
})
