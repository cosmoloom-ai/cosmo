import fs from 'node:fs'
import path from 'node:path'
import * as bus from '../bus'
import type { Envelope } from '../bus'
import * as groups from '../groups'
import { tf } from '../i18n'
import { InboxItem } from '../inbox'
import { AgentKind } from '../providers'
import { logWarn, writeAtomic } from '../store'
import { reason } from '../util/paths'
import { coalesce } from '../util/timing'
import { watchTree } from '../util/watch_tree'
import { firstLine, type Permissions } from './permissions'
import type { Run } from './run'
import type { Sessions } from './sessions'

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
        if (rel === 'outbox.jsonl') read()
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

  /** Route what was posted since the last time: the watcher tells at once, the clock makes sure. */
  look(): void {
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

  private route(posted: Envelope): void {
    const sender = this.sessions.get(posted.from_run)
    const message = sender ? { ...posted, from: sender.info.title } : posted
    try {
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
      case 'send':
        return this.send(message, sender)
      case 'done':
      case 'reply':
        // These come from Cosmo itself.
        return
    }
  }

  private send(message: Envelope, sender: Run | null): void {
    const { sessions } = this
    const to = message.to ?? 'user'
    if (to === 'user') return this.tellUser('report', message, sender, firstLine(message.body))
    if (groups.isGroup(to)) {
      const targets = [...sessions.live()].filter((run) => groups.matches(to, member(run), message.from_run))
      if (targets.length === 0) this.tellUser('error', message, null, tf('inbox.nobody_matches', { to }))
      for (const run of targets) sessions.deliver(run, message)
      return
    }
    const target = this.recipient(to)
    if (target) sessions.deliver(target, message)
    else this.tellUser('error', message, null, tf('inbox.unknown_recipient', { to }))
  }

  private tellUser(kind: 'report' | 'error', message: Envelope, sender: Run | null, title: string): void {
    const item = InboxItem.new_(kind, sender?.label ?? message.from, title, message.body)
    this.sessions.toInbox(null, { ...item, run_id: message.from_run })
  }

  /** The live session `to` names: its id, or its title. */
  private recipient(to: string): Run | null {
    const named = this.sessions.get(to)
    if (named?.live) return named
    const title = to.toLowerCase()
    return [...this.sessions.live()].find(({ info }) => info.title.toLowerCase() === title) ?? null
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
  branch: info.branch
})
