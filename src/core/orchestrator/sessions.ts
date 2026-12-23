import fs from 'node:fs'
import path from 'node:path'
import { homeFor } from '../accounts'
import { Attention, type Notice } from '../attention'
import * as bus from '../bus'
import type { Envelope } from '../bus'
import type { AppConfig } from '../config'
import * as crew from '../crew'
import { repository } from '../git'
import { t, tf } from '../i18n'
import * as inbox from '../inbox'
import { InboxItem } from '../inbox'
import { now } from '../model'
import * as plugins from '../plugins'
import type { ChatItem } from '../session'
import { logWarn, type Store } from '../store'
import { Emitter } from '../util/emitter'
import { inside, reason, samePath } from '../util/paths'
import type { Workspace } from '../workspace'
import { RunSaver } from './records'
import type { Run } from './run'
import { lastReport } from './turns'
import { type Report, RunState } from './types'

export interface OrchestratorEvents {
  /** What the UI shows of a run changed (`RunInfo`), it is new, or it is gone. */
  run: { id: string }
  /** A session's chat changed. */
  chat: { id: string }
  /** A session started to need the user or finished a turn (toasts and sounds). */
  notice: Notice
  /** An agent reported with `cosmo done`. Its session is still there. */
  report: { id: string } & Report
  /**
   * A session's agent is gone and does not come back by itself: its program ended, or the session was stopped. Not told when it sleeps, was
   * interrupted, or goes on with a waiting message at once. A report it made before was told first; `reported`: there is one, and the
   * user has said nothing since. An agent that ended without has not said that its work is done.
   */
  ended: { id: string; state: 'done' | 'failed' | 'stopped'; reported: boolean }
}

/** A change is saved within this; a chat that keeps growing once a second. */
const SAVE_STATE_MS = 50
const SAVE_CHAT_MS = 1000

/**
 * The runs of a workspace and what everyone who changes one needs: its state, its chat and log, its Inbox items. Changes are
 * told and saved from here. Listeners hear of them after the present work is done, once per run.
 */
export class Sessions extends Emitter<OrchestratorEvents> {
  readonly runs = new Map<string, Run>()
  /** Session files followed by some run: two runs never share one. */
  readonly claimed = new Set<string>()
  readonly attention = new Attention()
  readonly saver: RunSaver
  /** The session on screen. */
  on_screen: ReadonlySet<string> = new Set()
  /** The app quits: what ends now ends with it, and says nothing about the runs. */
  closed = false
  /** Called after the present work for the runs whose state changed. */
  onState: (runs: Run[]) => void = () => {}
  /** Called when something the state of a run depends on changed: an answer, a message for it, what its agent does. */
  wake: (run: Run) => void = () => {}

  private readonly changed = { run: new Set<string>(), chat: new Set<string>(), state: new Set<Run>() }
  private readonly news: (() => void)[] = []
  private telling = false

  constructor(
    readonly ws: Workspace,
    public config: AppConfig
  ) {
    super()
    this.saver = new RunSaver(ws.store)
  }

  add(run: Run): void {
    this.runs.set(run.id, run)
    run.onChat = (chat) => {
      chat.on('change', () => {
        if (this.runs.has(run.id)) this.tell('chat', run.id)
        this.save(run, true)
      })
    }
  }

  get(id: string | null | undefined): Run | null {
    return (id && this.runs.get(id)) || null
  }

  /** The run `id`; throws for one there is not. */
  need(id: string): Run {
    const run = this.runs.get(id)
    if (!run) throw new Error(t('session.gone'))
    return run
  }

  *live(): Generator<Run> {
    for (const run of this.runs.values()) if (run.live) yield run
  }

  // ---- changes ----

  setState(run: Run, state: RunState): void {
    const { info, proc } = run
    if (info.state === state) return
    if (info.state === 'working') proc.worked = proc.workedFor('working')
    info.state = state
    if (state !== 'idle') info.background = []
    else proc.interrupted = false
    proc.state_since = performance.now()
    if (!RunState.isLive(state)) info.ended ??= now()
    this.changed.state.add(run)
    this.touch(run)
  }

  /** The agent's UI is up and takes input. */
  ready(run: Run): void {
    const { proc, info } = run
    if (proc.ready && !info.starting) return
    proc.worked = proc.workedFor(info.state)
    proc.ready = true
    proc.state_since = performance.now()
    run.ever_ready = true
    // The message it was started with is about to be taken.
    if (proc.opens_turn && proc.in_turn === null) proc.sent_at = performance.now()
    info.starting = false
    info.screen_prompt = false
    this.touch(run)
  }

  /** What held the messages for `run` is over: a new turn began, the limit reset, it has another account, or the user says so. */
  openQueue(run: Run): void {
    run.proc.interrupted = false
    run.chat.setQueuePaused(false)
    if (run.limit === null) return
    run.limit = null
    run.info.limit_reset = null
    this.touch(run)
  }

  /** `run.info` or something saved with it changed. */
  touch(run: Run): void {
    this.show(run)
    this.save(run)
  }

  /** Something of `run.info` that is not saved changed. */
  show(run: Run): void {
    if (this.runs.has(run.id)) this.tell('run', run.id)
  }

  /** Save soon; `lazily` for what moves all the time while the agent works. */
  save(run: Run, lazily = false): void {
    if (this.runs.has(run.id)) this.saver.soon(run, lazily ? SAVE_CHAT_MS : SAVE_STATE_MS)
  }

  /** `run` follows another session file than `before`. */
  claim(run: Run, before: string | null): void {
    const [file] = run.source
    if (before !== null) this.claimed.delete(before)
    if (file !== null) this.claimed.add(file)
  }

  /** The run is gone. */
  drop(run: Run): void {
    this.runs.delete(run.id)
    if (run.source[0] !== null) this.claimed.delete(run.source[0])
    this.attention.forget(run.id)
    this.tell('run', run.id)
  }

  /** Tell something that happened once, after the changes that came with it. */
  announce<K extends 'report' | 'ended'>(event: K, value: OrchestratorEvents[K]): void {
    this.news.push(() => (this as Emitter<OrchestratorEvents>).emit<'report' | 'ended'>(event, value))
    this.tellSoon()
  }

  /** The agent of `run` is gone and does not come back by itself. */
  announceEnd({ id, chat }: Run, state: OrchestratorEvents['ended']['state']): void {
    this.announce('ended', { id, state, reported: lastReport(chat.entries()) !== null })
  }

  private tell(kind: 'run' | 'chat', id: string): void {
    this.changed[kind].add(id)
    this.tellSoon()
  }

  private tellSoon(): void {
    if (this.telling) return
    this.telling = true
    queueMicrotask(() => this.tellNow())
  }

  private tellNow(): void {
    this.telling = false
    const { run, chat, state } = this.changed
    const [runs, chats, states] = [[...run], [...chat], [...state]]
    for (const set of [run, chat, state]) set.clear()
    for (const { id, info } of states) if (this.runs.has(id)) this.attention.observe(id, info.state)
    if (runs.length > 0) this.ws.events.bump('runs', runs)
    if (chats.length > 0) this.ws.events.bump('chat', chats)
    for (const id of runs) this.emit('run', { id })
    for (const id of chats) this.emit('chat', { id })
    for (const notice of this.attention.takeNotices()) this.emit('notice', notice)
    for (const tellOne of this.news.splice(0)) tellOne()
    this.onState(states.filter(({ id }) => this.runs.has(id)))
  }

  // ---- chat and log ----

  say(run: Run, item: ChatItem): void {
    run.chat.push(item)
  }

  /** One of Cosmo's own lines in the chat. */
  note(run: Run, text: string): void {
    this.say(run, { type: 'status', text })
  }

  log(run: Run, line: string): void {
    run.addLog(line)
    this.appendLog(run, line)
  }

  /** Lines for the run's log file only. */
  appendLog(run: Run, text: string): void {
    // A removed run leaves no file behind.
    if (!this.runs.has(run.id)) return
    try {
      fs.appendFileSync(path.join(this.ws.store.runsDir(), `${run.id}.log`), `${text}\n`)
    } catch (e) {
      logWarn(`log of session ${run.id}: ${reason(e)}`)
    }
  }

  // ---- Inbox and plugins ----

  /** Put an item into the user's Inbox about `run`. */
  toInbox(run: Run | null, item: InboxItem): InboxItem {
    if (run) item.run_id = run.id
    this.changeInbox((store) => inbox.push(store, item))
    return item
  }

  /** Change the Inbox file; a failure is logged, as it must not stop the agents. */
  changeInbox(change: (store: Store) => void): void {
    try {
      change(this.ws.store)
    } catch (e) {
      logWarn(`inbox: ${reason(e)}`)
    }
    this.ws.events.bump('inbox')
  }

  /** Put a message into the mailbox of `run`: it reads it with `cosmo wait`, or gets it typed when it is idle. */
  deliver(run: Run, message: Envelope): void {
    try {
      bus.deliver(this.ws.store, run.id, message)
      this.wake(run)
    } catch (e) {
      logWarn(`message for session ${run.id}: ${reason(e)}`)
    }
  }

  fire(event: plugins.Event, vars: Record<string, string>): void {
    void plugins.fire(this.ws.store, this.ws.root, event, vars)
  }

  // ---- what a run belongs to ----

  crewOf(run: Pick<Run['spec'], 'crew_id'>): crew.Crew | null {
    return run.crew_id === null ? null : (crew.load(this.ws.store).find((c) => c.id === run.crew_id) ?? null)
  }

  /** The ids of the runs above `run`, nearest first. */
  above(run: Run): string[] {
    const ids: string[] = []
    // A record edited by hand could make a circle.
    for (let id = run.info.parent; id !== null && !ids.includes(id); id = this.get(id)?.info.parent ?? null) ids.push(id)
    return ids
  }

  children(run: Run): Run[] {
    return [...this.runs.values()].filter((r) => r.info.parent === run.id)
  }

  /** Whether a follow-up can go on with the agent's own conversation. */
  resumable(run: Run): boolean {
    return run.conversationExists(homeFor('claude', run.account))
  }

  updateResumable(run: Run): void {
    const resumable = this.resumable(run)
    if (run.info.resumable === resumable) return
    run.info.resumable = resumable
    this.touch(run)
  }

  /** Why the agent of `run` cannot start again in its folder. */
  cannotStart(run: Run): string | null {
    const { cwd } = run.info
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return tf('chat.folder_missing', { path: cwd })
    return run.restored && !this.belongs(cwd) ? tf('chat.folder_outside', { path: cwd }) : null
  }

  /** Whether a folder is in the workspace or in a git worktree of its repository. */
  belongs(cwd: string): boolean {
    const { root } = this.ws
    if (inside(cwd, root)) return true
    const shared = repository(root)?.common_dir
    const its = shared && repository(cwd)?.common_dir
    return Boolean(its && samePath(its, shared))
  }
}
