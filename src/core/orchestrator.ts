import fsp from 'node:fs/promises'
import path from 'node:path'
import * as accounts from './accounts'
import { Accounts } from './accounts'
import type { Source } from './activity'
import { AppConfig } from './config'
import * as liveRuns from './config/live_runs'
import { isTrusted } from './config/workspace_trust'
import { RunAccounts } from './orchestrator/account'
import { AfterLimit } from './orchestrator/after_limit'
import { Background } from './orchestrator/background'
import { LeftRunning } from './orchestrator/left_running'
import { Budgets, spentBy } from './orchestrator/budget'
import { Branching, type RewindCheck } from './orchestrator/branching'
import { type Answer, Delegation, type HandedOver, type Order, standingOf } from './orchestrator/delegation'
import { Exits } from './orchestrator/exits'
import { Follower } from './orchestrator/follow'
import { Launcher } from './orchestrator/launch'
import { Lifecycle } from './orchestrator/lifecycle'
import { LinkReader } from './orchestrator/link_reader'
import { LiveChanges } from './orchestrator/live_changes'
import { Mail } from './orchestrator/mail'
import { Permissions } from './orchestrator/permissions'
import { ProjectUsage } from './orchestrator/project_usage'
import { hooksFile } from './orchestrator/records'
import { restore } from './orchestrator/restore'
import { Router } from './orchestrator/router'
import type { Run } from './orchestrator/run'
import { ScreenReader } from './orchestrator/screen'
import { Sessions, type OrchestratorEvents } from './orchestrator/sessions'
import { Signals } from './orchestrator/signals'
import { Snapshots } from './orchestrator/snapshots'
import { TimeRules } from './orchestrator/time_rules'
import { turnsOf } from './orchestrator/turns'
import { Ways } from './orchestrator/ways'
import { WorkLog } from './orchestrator/work_log'
import type { Applied, ChatView, LiveChange, RunInfo, RunSpec } from './orchestrator/types'
import { t } from './i18n'
import type { AgentKind, Effort, Permission } from './providers'
import type { ChatChange } from './session'
import type { Connected } from './session/composer'
import { latestTurns } from './session/turns'
import type { Turn } from './session/history'
import type { Stats } from './session/stats'
import type { Spent, Tokens } from './session/usage_ledger'
import type { TermSession } from './term'
import { sleep } from './util/async'
import { coalesce } from './util/timing'
import type { Workspace } from './workspace'

export { agentByName } from './orchestrator/agent_name'
export type { RewindCheck } from './orchestrator/branching'
export type { HandedOver, Order } from './orchestrator/delegation'
export type { OrchestratorEvents } from './orchestrator/sessions'
export type { AgentCan, Applied, ChatView, LiveChange } from './orchestrator/types'
export { RunInfo, RunSpec, RunState, Stall } from './orchestrator/types'

/** The most of a conversation that another agent reads at once. */
const READ_CHARS = 60_000
/** At the end, how long an agent's last records are waited for. */
const LAST_RECORDS_MS = 2000

/**
 * The agent sessions of a workspace: it starts them, follows them, carries messages between them and the user, and keeps them on disk.
 * What an agent does (its terminal, its records, the bus) moves a session at once; `tick`, about once a second, is only for rules about
 * time. Listeners are told of changes by `run`, `chat` and `notice`.
 */
export class Orchestrator {
  private readonly sessions: Sessions
  private readonly launcher: Launcher
  private readonly permissions: Permissions
  private readonly router: Router
  private readonly mail: Mail
  private readonly live: LiveChanges
  private readonly follower: Follower
  private readonly snapshots = new Snapshots()
  private readonly accounts: RunAccounts
  private readonly lifecycle: Lifecycle
  private readonly delegation: Delegation
  private readonly budgets: Budgets
  private readonly workLog: WorkLog
  private readonly branching: Branching
  private readonly background: Background
  private readonly rules: TimeRules
  private readonly ways: Ways
  private readonly projectUsage: ProjectUsage
  private readonly inboxChanged = coalesce(() => this.permissions.reconcile(), 0, 50)
  private readonly stopListening: () => void
  /** The runs last noted as running. */
  private noted = ''
  private closing: Promise<void> | null = null

  private constructor(readonly workspace: Workspace, config: AppConfig) {
    const sessions = (this.sessions = new Sessions(workspace, config))
    const launcher = (this.launcher = new Launcher(sessions))
    const permissions = (this.permissions = new Permissions(sessions))
    this.mail = new Mail(sessions, launcher)
    this.live = new LiveChanges(sessions)
    this.accounts = new RunAccounts(sessions, launcher)
    this.ways = new Ways(sessions, launcher, permissions)
    this.lifecycle = new Lifecycle(sessions, launcher, permissions, this.mail, this.snapshots)
    this.delegation = new Delegation(sessions, launcher, this.lifecycle, this.mail)
    this.budgets = new Budgets(sessions, this.lifecycle, this.mail)
    this.workLog = new WorkLog(sessions)
    this.router = new Router(sessions, permissions)
    this.branching = new Branching(sessions, launcher, this.snapshots)
    this.background = new Background(sessions, this.lifecycle)
    this.projectUsage = new ProjectUsage(workspace.root, () => AppConfig.worktreeBase(sessions.config), sessions.records.db)
    this.rules = new TimeRules(sessions, this.background, new LeftRunning(sessions), new AfterLimit(sessions, this.mail))
    const exits = new Exits(sessions, permissions, this.router, this.mail, this.ways)
    this.follower = new Follower(
      sessions,
      new Signals(sessions, permissions, this.accounts, this.ways),
      new ScreenReader(sessions, permissions, this.live, this.mail),
      new LinkReader(sessions, this.mail, this.ways),
      exits
    )
    launcher.onStarted = (run, proc) => this.follower.attach(run, proc)
    launcher.onFailed = (run, proc) => exits.failed(run, proc)
    sessions.wake = (run) => this.follower.wake(run)
    sessions.onState = (runs) => this.stateChanged(runs)
    sessions.on('chat', ({ id }) => this.chatChanged(id))
    this.stopListening = workspace.events.on('change', ({ domain }) => domain === 'inbox' && this.inboxChanged())
  }

  /** The sessions of `workspace`, with the saved ones. Those that ran when Cosmo last quit wait for `resumeInterrupted`. */
  static async open(workspace: Workspace, config: AppConfig): Promise<Orchestrator> {
    const orchestrator = new Orchestrator(workspace, config)
    const { sessions, permissions, router, follower } = orchestrator
    const running = await restore(sessions, permissions)
    router.start(running)
    for (const id of running.keys()) {
      const run = sessions.need(id)
      follower.attach(run, run.proc)
    }
    return orchestrator
  }

  on<K extends keyof OrchestratorEvents>(event: K, listener: (value: OrchestratorEvents[K]) => void): () => void {
    return this.sessions.on(event, listener)
  }

  setConfig(config: AppConfig): void {
    this.sessions.config = config
  }

  private stateChanged(runs: Run[]): void {
    if (this.sessions.closed) return
    this.launcher.pump()
    for (const run of runs) {
      this.snapshots.take(run)
      this.workLog.look(run)
      this.delegation.look(run)
      const parent = this.sessions.get(run.info.parent)
      if (!parent) continue
      this.delegation.look(parent)
      this.follower.wake(parent)
    }
    this.noteLive()
  }

  /** Note which sessions run here, or go on after a usage limit, in Cosmo's own settings: when Cosmo quits or crashes, those come back. */
  private noteLive(): void {
    const ids = [...this.sessions.runs.values()].filter((run) => run.live || run.interrupted || run.info.limit_reset !== null).map((run) => run.id)
    if (ids.join() === this.noted) return
    this.noted = ids.join()
    liveRuns.set(this.workspace.root, ids)
  }

  private chatChanged(id: string): void {
    const run = this.sessions.get(id)
    if (!run) return
    this.snapshots.take(run)
    // A session has the name its agent gave the conversation, until somebody names it.
    const title = !run.renamed ? run.chat.agentTitle()?.[0] : undefined
    if (title && title !== run.info.title) this.setTitle(run, title)
  }

  // ---- reading ----

  /** Every session, the one started last first. */
  runs(): RunInfo[] {
    return [...this.sessions.runs.values()].map((run) => this.infoOf(run)).sort((a, b) => b.started - a.started)
  }

  run(id: string): RunInfo | null {
    const run = this.sessions.get(id)
    return run && this.infoOf(run)
  }

  private infoOf(run: Run): RunInfo {
    return { ...run.info, limited: run.limit !== null, chat_revision: this.revisionOf(run), unseen: this.sessions.attention.isUnseen(run.id) }
  }

  /** A saved chat nobody has looked at yet is not read for this. */
  private revisionOf(run: Run): number {
    return run.chatLoaded ? run.chat.revision() : 1
  }

  liveCount(): number {
    return [...this.sessions.live()].length
  }

  /** Cosmo's lines about a run and the agent's screen, or for one from an earlier Cosmo what was saved of both. */
  async log(id: string): Promise<string[]> {
    const run = this.sessions.get(id)
    if (!run) return []
    const { term, link } = run.proc
    if (term || link || run.log.length > 0) return [...run.log, ...(term?.lines() ?? link?.said.split('\n') ?? [])]
    const saved = await fsp.readFile(path.join(this.workspace.store.runsDir(), `${id}.log`), 'utf8').catch(() => '')
    return saved.trimEnd().split(/\r?\n/).filter((line, i, all) => line || all.length > 1)
  }

  /** The terminal of a run's agent, once it has started: to draw, and for the user's keys. */
  terminal(id: string): TermSession | null {
    return this.sessions.get(id)?.proc.term ?? null
  }

  /** The talk with the agent as text, the newest of it: what there is to read of one without a terminal. */
  conversation(id: string): string {
    return latestTurns(turnsOf(this.sessions.need(id).chat.entries()), READ_CHARS, READ_CHARS).text
  }

  /** What the agent of a connected session takes after a `/`; null: it is in its terminal. */
  offered(id: string): Connected | null {
    const { info, offered } = this.sessions.need(id)
    return info.connected ? { told: offered } : null
  }

  /** The process of a run's agent while it runs. */
  pid(id: string): number | null {
    const proc = this.sessions.get(id)?.proc
    return proc?.alive ? proc.program!.pid() : null
  }

  chat(id: string): ChatView | null {
    const run = this.sessions.get(id)
    if (!run) return null
    const { chat, info } = run
    const queued = chat.queued()
    return {
      revision: chat.revision(),
      entries: chat.entries(),
      source: info.chat_source,
      queued: queued.map((q) => q.text),
      queued_ids: queued.map((q) => q.id),
      queue_paused: chat.queuePaused(),
      usage: chat.usage()
    }
  }

  /** What changed in a session's chat since `revision`, so that a long one is not sent again for every word. */
  chatSince(id: string, revision: number): ChatChange | null {
    return this.sessions.get(id)?.chat.changesSince(revision) ?? null
  }

  /** What the user and the agent said, oldest first. */
  turns(id: string): Turn[] {
    const run = this.sessions.get(id)
    return run ? turnsOf(run.chat.entries()) : []
  }

  /** What the agent said last; null: nothing yet. */
  lastWords(id: string): string | null {
    const item = this.sessions.get(id)?.chat.entries().findLast(({ item }) => item.type === 'agent_text')?.item
    return item?.type === 'agent_text' ? item.text : null
  }

  /** What came of what a session was asked last. `rests`: it was interrupted, or comes back by itself. Null: the session is gone. */
  outcome(id: string): 'at_work' | 'rests' | Answer | null {
    const run = this.sessions.get(id)
    return run && standingOf(this.sessions, run)
  }

  /** The tokens a session's conversation used so far; see `spent`. */
  async tokens(id: string): Promise<Tokens | null> {
    return (await this.spent(id))?.tokens ?? null
  }

  /** What a session's conversation used so far (`spentBy`). */
  async spent(id: string): Promise<Spent | null> {
    const run = this.sessions.get(id)
    return run && spentBy(run)
  }

  /** What the agents used in this project in the last `days` days, today included; null: ever. */
  usage(days: number | null): Promise<Stats> {
    return this.projectUsage.read(days)
  }

  /** The titles of the work a session waits for before it begins. */
  waitsToBegin(id: string): string[] {
    const run = this.sessions.get(id)
    return run?.info.state === 'queued' ? run.spec.after.flatMap((one) => this.sessions.get(one)?.info.title ?? []) : []
  }

  /** Every session for the activity log; a chat is read only when the log gets to it. */
  activitySources(): Source[] {
    return [...this.sessions.runs.values()].map((run) => ({ info: this.infoOf(run), chat: { entries: () => run.chat.entries() } }))
  }

  // ---- starting and ending ----

  /** Start an agent. It has its id at once; the rest (its worktree, its process) follows. */
  start(spec: RunSpec): string {
    return this.launcher.start(spec).id
  }

  /** `start` with more arguments for the agent, after Cosmo's own (an automation's). */
  startWithArgs(spec: RunSpec, extraArgs: string[]): string {
    return this.launcher.start(spec, (run) => void (run.extra_args = extraArgs)).id
  }

  /** A session that resumes a conversation the agent keeps on disk (`source`). */
  startResumed(agent: AgentKind, session: string, source: string, cwd: string, title: string): string {
    return this.lifecycle.startResumed(agent, session, source, cwd, title).id
  }

  /** Hand a session's conversation to another agent, in a new session. */
  async handoff(id: string, agent: AgentKind): Promise<string> {
    return (await this.lifecycle.handoff(this.sessions.need(id), agent)).id
  }

  stop(id: string): void {
    const run = this.sessions.get(id)
    if (run) this.lifecycle.stop(run)
  }

  /** End the running turn, not the session. What waits for the agent then waits for "Resume". */
  interrupt(id: string): Promise<void> {
    return this.lifecycle.interrupt(this.sessions.need(id))
  }

  /** Remove a session and its helpers for good. Returns the ids of what went. */
  remove(id: string): string[] {
    const run = this.sessions.get(id)
    return run ? this.lifecycle.remove(run) : []
  }

  restart(id: string): void {
    this.lifecycle.restart(this.sessions.need(id))
  }

  /**
   * Bring an ended session's agent back without a message. With `tell`, one that was cut off in the middle of a turn is told to check what
   * its last command did, a few times at most. Returns whether it was started.
   */
  reopen(id: string, { tell } = { tell: false }): boolean {
    const run = this.sessions.get(id)
    return run !== null && this.lifecycle.reopen(run, tell)
  }

  wantsReopen(id: string): boolean {
    const run = this.sessions.get(id)
    return run !== null && this.lifecycle.wantsReopen(run)
  }

  /**
   * The sessions that ran when Cosmo last quit come back, once the user trusts the workspace: its files, which name them, can come from
   * somebody else. `tell`: as in `reopen`. Returns how many.
   */
  resumeInterrupted({ tell } = { tell: false }): number {
    return isTrusted(this.workspace.root) ? this.lifecycle.resumeInterrupted(tell) : 0
  }

  /** Every agent in `folder` stops until its session is opened. Returns how many can go on then. */
  sleepIn(folder: string): number {
    return this.lifecycle.sleepIn(folder)
  }

  /** Its agent stops and comes back when the session is opened. False: it could not go on then, so it was left as it is. */
  sleep(id: string): boolean {
    const run = this.sessions.need(id)
    if (!run.live || !this.sessions.resumable(run)) return false
    this.lifecycle.hibernate(run)
    return true
  }

  rename(id: string, title: string): void {
    const name = title.trim()
    if (!name) throw new Error(t('session.empty_name'))
    const run = this.sessions.need(id)
    run.renamed = true
    this.setTitle(run, name)
  }

  /** Its worktree is on another branch now: Cosmo changed it, not its agent. */
  isOn(id: string, branch: string): void {
    const run = this.sessions.need(id)
    if (run.info.branch === branch) return
    run.info.branch = branch
    this.sessions.touch(run)
  }

  private setTitle(run: Run, title: string): void {
    run.spec.title = title
    run.info.title = title
    this.sessions.touch(run)
  }

  // ---- work an agent hands to others ----

  /** The agent of session `from` hands work to another one. Its answer goes there by itself; see `Delegation`. */
  async delegate(from: string, order: Order): Promise<HandedOver> {
    const { id } = await this.delegation.start(this.sessions.need(from), order)
    return this.delegation.read(this.sessions.need(from), id)
  }

  /** What `from` handed over, and to whom. */
  delegated(from: string): HandedOver[] {
    return this.delegation.list(this.sessions.need(from))
  }

  /** The state of one of them, and its answer once there is one. */
  readDelegated(from: string, id: string): HandedOver & { answer: string | null } {
    return this.delegation.read(this.sessions.need(from), id)
  }

  tellDelegated(from: string, id: string, text: string): void {
    this.delegation.send(this.sessions.need(from), id, text)
  }

  stopDelegated(from: string, id: string): void {
    this.delegation.stop(this.sessions.need(from), id)
  }

  // ---- messages ----

  sendToSession(id: string, text: string): void {
    this.mail.send(this.sessions.need(id), text)
  }

  /** From the chat's composer: queued while the agent works, unless it is to `steer` the running turn. */
  sendFromChat(id: string, text: string, steer: boolean): void {
    this.mail.compose(this.sessions.need(id), text, steer)
  }

  /** To those of these sessions that run, each when its turn is over. Returns how many get it. */
  broadcast(ids: readonly string[], text: string): number {
    return this.mail.broadcast(ids, text)
  }

  /** Change a queued message; an empty text deletes it. False when it was sent meanwhile. */
  editQueued(id: string, message: number, text: string): boolean {
    return this.sessions.get(id)?.chat.editQueued(message, text) ?? false
  }

  removeQueued(id: string, message: number): boolean {
    return (this.sessions.get(id)?.chat.removeQueued(message) ?? null) !== null
  }

  /** Move a queued message `by` places (negative: sooner). */
  moveQueued(id: string, message: number, by: number): boolean {
    return this.sessions.get(id)?.chat.moveQueued(message, by) ?? false
  }

  /** Send a queued message into the running turn now. */
  steerQueued(id: string, message: number): void {
    this.mail.steerQueued(this.sessions.need(id), message)
  }

  /** Send a message again that was `unconfirmed`: chat entry `seq` goes, and its text is sent anew. */
  sendAgain(id: string, seq: number): void {
    this.mail.sendAgain(this.sessions.need(id), seq)
  }

  /** The whole queue goes in as one message; commands stay apart. */
  sendAllQueued(id: string): void {
    const run = this.sessions.need(id)
    run.chat.mergeQueued(run.isCommand)
    this.mail.resumeQueue(run)
  }

  /** "Resume": a held queue goes on. */
  resumeQueue(id: string): void {
    this.mail.resumeQueue(this.sessions.need(id))
  }

  /** The user answers an Inbox item. For a permission request, words that mean yes allow it, all others deny it. */
  answer(itemId: string, reply: string): void {
    if (!this.background.answered(itemId, reply)) this.permissions.answerItem(itemId, reply)
  }

  /** Allow once or deny. */
  answerPermission(id: string, request: string, allow: boolean): void {
    this.permissions.answer(this.sessions.need(id), request, allow)
  }

  /** "Don't continue" after a usage limit. */
  skipContinue(id: string): void {
    const run = this.sessions.get(id)
    if (!run) return
    run.info.limit_reset = null
    this.sessions.touch(run)
    this.noteLive()
  }

  // ---- settings of a session ----

  canChangeLive(id: string): LiveChange {
    const run = this.sessions.get(id)
    return run ? this.live.can(run) : { model: false, effort: false, access: false }
  }

  /** Go on in the agent's own terminal, or out of it, with the same conversation. */
  switchWay(id: string, inTerminal: boolean): void {
    this.ways.switchTo(this.sessions.need(id), inTerminal)
  }

  setModel(id: string, model: string): Applied {
    return this.live.setModel(this.sessions.need(id), model)
  }

  setEffort(id: string, effort: Effort): Applied {
    return this.live.setEffort(this.sessions.need(id), effort)
  }

  setAccess(id: string, access: Permission): Applied {
    return this.live.setAccess(this.sessions.need(id), access)
  }

  /** Whom its agent divides work among from its next message on; null: nobody. */
  setTeam(id: string, team: string | null): void {
    const run = this.sessions.need(id)
    if (run.spec.team === team) return
    run.spec.team = team
    run.info.team = team
    this.sessions.touch(run)
  }

  /** The saved account a session runs under; null: the system's, or its agent has none. */
  accountId(id: string): string | null {
    return this.sessions.get(id)?.account ?? null
  }

  /** The name of that account. */
  accountOf(id: string): string | null {
    return Accounts.get(accounts.get(), this.accountId(id))?.label ?? null
  }

  switchAccount(id: string, account: string | null): Promise<void> {
    return this.accounts.switchTo(this.sessions.need(id), account)
  }

  // ---- forks and rewind ----

  canFork(id: string): boolean {
    const run = this.sessions.get(id)
    return run !== null && this.branching.canFork(run)
  }

  /** A new session with the conversation through the turn of chat entry `seq` (null: the last finished one). Returns its id. */
  async fork(id: string, seq: number | null = null, question: string | null = null): Promise<string> {
    return (await this.branching.fork(this.sessions.need(id), seq, question)).id
  }

  /** Ask something in a fork beside the chat, which keeps running. */
  sideChat(id: string, question: string): Promise<string> {
    return this.fork(id, null, question)
  }

  /** Whether the session can go back to before the prompt in chat entry `seq`; rejects with why it cannot. */
  rewindCheck(id: string, seq: number): Promise<RewindCheck> {
    return this.branching.rewindCheck(this.sessions.need(id), seq)
  }

  /** Go back to before that prompt, with the workspace's `files` too if asked. Resolves to the prompt's text, for the composer. */
  rewind(id: string, seq: number, files: boolean): Promise<string> {
    return this.branching.rewind(this.sessions.need(id), seq, files)
  }

  // ---- the user and the clock ----

  /** The session on screen (null: none of this workspace's) and whether a window has the keyboard. One that sleeps comes back. `beside`: those in windows of their own. */
  setViewing(id: string | null, focused: boolean, beside: readonly string[] = []): void {
    const { sessions } = this
    sessions.on_screen = new Set(id === null ? beside : [id, ...beside])
    const run = sessions.get(id)
    if (run?.info.hibernated && !run.live) this.lifecycle.reopen(run)
    if (sessions.attention.setViewing(id, focused, beside) && run) sessions.show(run)
    for (const other of beside) if (focused && sessions.attention.markSeen(other)) sessions.show(sessions.need(other))
  }

  /** Apply the rules about time: call it about once a second. */
  tick(): void {
    if (this.sessions.closed) return
    this.router.look()
    this.budgets.apply()
    this.delegation.apply()
    this.rules.apply()
  }

  // ---- the end ----

  /** Cosmo quits: every agent ends, and every session is saved as it was, so that the next Cosmo brings them back. */
  shutdown(): Promise<void> {
    return this.close(false)
  }

  /** The window closes, and the agents in the background core go on without it; the others end. */
  detach(): Promise<void> {
    return this.close(true)
  }

  private close(keep: boolean): Promise<void> {
    return (this.closing ??= this.closeNow(keep))
  }

  private async closeNow(keep: boolean): Promise<void> {
    const { sessions } = this
    // What changed just now is not told any more.
    this.noteLive()
    // Their next state would be "ended": they are saved as they are.
    sessions.closed = true
    this.stopListening()
    this.inboxChanged.cancel()
    this.router.close()
    this.delegation.close()
    const live = [...sessions.live()]
    const staying = keep ? live.filter(({ proc }) => proc.alive && proc.program!.isKept()) : []
    for (const run of live) if (!staying.includes(run)) run.proc.kill()
    for (const run of staying) {
      // The next window hears the hooks from here on. What the last look below still finds it hears again, so that nothing is missed.
      run.hooks_read = (await fsp.stat(hooksFile(this.workspace.store, run.id)).catch(() => null))?.size ?? 0
      sessions.save(run)
    }
    await Promise.all(live.map(({ proc }) => Promise.race([proc.reader?.finish(), sleep(LAST_RECORDS_MS)])))
    for (const { proc } of sessions.runs.values()) proc.detach()
    // The background core forgets those that ended now: the next Cosmo would take them for agents that broke down while it was away.
    for (const { proc } of live) if (proc.program?.isKept()) proc.program[proc.alive && staying.some((run) => run.proc === proc) ? 'detach' : 'forget']()
    sessions.records.flush()
    await this.lifecycle.settled()
    await sessions.records.close()
    if (staying.length > 0) this.router.leave()
  }
}
