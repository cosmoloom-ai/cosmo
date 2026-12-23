import fs from 'node:fs'
import path from 'node:path'
import * as control from '../control'
import { lookup } from '../i18n'
import { now } from '../model'
import { RunSpec, RunState, type RunInfo } from '../orchestrator/types'
import * as projectEnv from '../project_env'
import { AgentKind, detect } from '../providers'
import { logWarn } from '../store'
import { fill } from '../../shared/fill'
import { Emitter } from '../util/emitter'
import { inside, reason, samePath } from '../util/paths'
import { coalesce } from '../util/timing'
import { Book, file, load, update } from './book'
import * as extraArgs from './extra_args'
import * as precheck from './precheck'
import { Automation, PrecheckResult, type Due, type Run } from './types'

/** What the scheduler needs of the `Orchestrator` of an open workspace. */
export interface Sessions {
  runs(): readonly Pick<RunInfo, 'id' | 'state' | 'starting' | 'cwd'>[]
  startWithArgs(spec: RunSpec, args: string[]): string
  sendToSession(id: string, text: string): void
}

export interface Host {
  /** The folders of the workspaces open in this app. */
  roots(): readonly string[]
  sessions(root: string): Sessions | null
}

interface Events {
  /** `book` changed. */
  change: void
  /** A scheduled run started. */
  started: { automation: Automation; run: Run }
  /** The file cannot be read or written (why); told once. */
  problem: string
}

/** A session is started and prompted within this; an idle one is not "finished" before. */
const SETTLE_SECS = 10
/** How soon to look again at a slot left to another Cosmo (nothing tells when that one closes) or that could not be saved. */
const RETRY_SECS = 60
/** A clock that was set, or a sleep nobody told about, delays a run by at most this. */
const LONGEST_WAIT_SECS = 10 * 60
/** A new file watch may miss what happens in its first moment (macOS), so the file is looked at again after this. */
const WATCHING_MS = 1000

const say = (key: string, values: Record<string, string> = {}): string => fill(lookup('app', `automations.${key}`) ?? key, values)

/** One folder, however it is spelled. */
const sameFolder = (a: string, b: string): boolean => samePath(a, b) || (inside(a, b) && inside(b, a))

/**
 * Runs the automations of the workspaces open in this app: one timer waits for the next slot, and `check()` looks at once.
 * A workspace is open in at most one Cosmo, and only that one runs its automations; a slot of one open nowhere is recorded
 * as skipped. One run at a time: a slot whose last run still goes on is skipped too.
 */
export class Scheduler extends Emitter<Events> {
  /** Automations and runs as last read. */
  book = new Book()
  private seen = ''
  /** What could not be saved yet: it goes out with the next save. */
  private unsaved: ((book: Book) => void)[] = []
  private problem = ''
  private timer: NodeJS.Timeout | null = null
  private watcher: fs.FSWatcher | null = null
  private watching: NodeJS.Timeout | null = null
  private working: Promise<void> | null = null
  private again = false
  private stopped = false
  /** Runs whose precheck runs in this app. */
  private readonly checking = new Set<string>()
  private readonly fileChanged = coalesce(() => this.check(), 50, 500)

  constructor(private readonly host: Host) {
    super()
  }

  start(): void {
    const target = file()
    fs.mkdirSync(path.dirname(target), { recursive: true })
    try {
      this.watcher = fs.watch(path.dirname(target), (_, name) => {
        if (name === null || name === path.basename(target)) this.fileChanged()
      })
      this.watcher.on('error', () => this.watcher?.close())
      this.watching = setTimeout(() => this.check(), WATCHING_MS)
    } catch (e) {
      logWarn(`automations: cannot watch ${path.dirname(target)}: ${reason(e)}`)
    }
    this.reload()
    this.check()
  }

  stop(): void {
    this.stopped = true
    this.watcher?.close()
    this.fileChanged.cancel()
    for (const timer of [this.timer, this.watching]) if (timer) clearTimeout(timer)
  }

  /** Look now: a workspace was opened or closed, a session's state changed, the computer woke up. */
  check(): void {
    if (this.working) this.again = true
    else this.working = this.look()
  }

  /** Resolves when nothing it was told of is left to look at. */
  async settled(): Promise<void> {
    while (this.working) await this.working
  }

  /** Start an automation at once, paused or not, without its precheck (`rerunOf`: the run it repeats). */
  async runNow(id: string, rerunOf: string | null = null): Promise<Run> {
    const workspace = this.book.get(id)?.workspace
    const elsewhere = workspace !== undefined && (await this.openElsewhere([workspace])).size > 0
    const at = now()
    const { automation, run } = this.change((book) => {
      const found = book.get(id)
      if (!found) throw new Error(say('err_no_such', { id }))
      return { automation: found, run: Object.assign(book.newRun(found, at, 'manual', at), { rerun_of: rerunOf }) }
    })
    const started = elsewhere ? this.finish(run, 'failed', say('err_other_window')) : this.dispatch(automation, run)
    if (started.status === 'failed') throw new Error(started.error ?? '')
    return started
  }

  private async look(): Promise<void> {
    try {
      do {
        this.again = false
        await this.pass()
      } while (this.again && !this.stopped)
    } catch (e) {
      this.tell(e)
    } finally {
      this.working = null
      if (!this.stopped) this.arm()
    }
  }

  private async pass(): Promise<void> {
    this.reload()
    const elsewhere = await this.openElsewhere(this.waiting())
    if (this.stopped) return
    const work = (book: Book): Work => this.work(book, elsewhere, now())
    if (isIdle(work(this.book)) && this.unsaved.length === 0) return
    const starts = this.change((book) => {
      const todo = work(book)
      for (const run of todo.lost) end(run, 'failed', say('err_closed'))
      for (const { run, failed } of todo.finished) end(run, 'finished', failed ? say('err_agent_failed') : null)
      return todo.due.flatMap(({ automation, due }) => this.take(book, automation, due) ?? [])
    })
    for (const { automation, run } of starts) {
      if (automation.precheck) void this.gate(automation, run)
      else this.dispatch(automation, run)
    }
  }

  /** What the book asks for now. `elsewhere`: the workspaces another running Cosmo has open; their runs are its own. */
  private work(book: Book, elsewhere: ReadonlySet<string>, at: number): Work {
    const lost: Run[] = []
    const finished: Work['finished'] = []
    for (const run of book.runs) {
      const workspace = book.get(run.automation_id)?.workspace
      if (workspace === undefined || elsewhere.has(workspace)) continue
      if (run.status === 'starting' && !this.checking.has(run.id)) lost.push(run)
      if (run.status !== 'running') continue
      const sessions = this.sessions(workspace)
      if (!sessions) continue
      const session = sessions.runs().find((s) => s.id === run.session)
      if (hasEnded(session, at - (run.dispatched_at ?? 0))) finished.push({ run, failed: session?.state === 'failed' })
    }
    const due = book.automations
      .filter((a) => !elsewhere.has(a.workspace))
      .flatMap((automation) => {
        const found = Automation.due(automation, at)
        return found ? [{ automation, due: found }] : []
      })
    return { lost, finished, due }
  }

  /** Record what becomes of a slot, and move on to the next one. A run that is to start is returned. */
  private take(book: Book, automation: Automation, due: Due): { automation: Automation; run: Run } | null {
    const at = now()
    const run = due.kind === 'run' ? this.startOrSkip(book, automation, due.slot, at) : null
    if (due.kind === 'missed') book.skip(automation, due.slot, 'missed', say('err_missed'), at)
    if (run) automation.last_run_at = at
    Automation.advance(automation, at)
    return run && { automation, run }
  }

  private startOrSkip(book: Book, automation: Automation, slot: number, at: number): Run | null {
    const before = book.runsOf(automation.id)
    const why = !this.sessions(automation.workspace)
      ? 'err_not_open'
      : before.some((r) => r.status === 'starting')
        ? 'err_queued'
        : before.some((r) => r.status === 'running')
          ? 'err_still_running'
          : null
    if (why === null) return book.newRun(automation, slot, 'scheduled', at)
    book.skip(automation, slot, 'unavailable', say(why), at)
    return null
  }

  /** Run the precheck, then start the run or record why not. */
  private async gate(automation: Automation, run: Run): Promise<void> {
    this.checking.add(run.id)
    try {
      const folder = automation.workspace_mode === 'existing' ? Automation.folder(automation) : automation.workspace
      if (!isFolder(folder)) return void this.finish(run, 'failed', say('err_folder', { path: folder }))
      const { command, timeout_secs } = automation.precheck!
      const result = await precheck.run(command, folder, await projectEnv.resolve(automation.workspace), timeout_secs)
      if (this.stopped) return
      const kept = this.change((book) => {
        const present = book.run(run.id)
        if (!present) return null
        present.precheck = result
        if (!PrecheckResult.passed(result)) end(present, 'gated', PrecheckResult.failure(result))
        return { automation: book.get(run.automation_id), run: present }
      })
      if (kept?.automation && kept.run.status === 'starting') this.dispatch(kept.automation, kept.run)
    } catch (e) {
      this.finish(run, 'failed', `${say('err_precheck_lost')} ${reason(e)}`)
    } finally {
      this.checking.delete(run.id)
    }
  }

  /** Start the run's session, or hand its prompt to the session it continues; the run as recorded. */
  private dispatch(automation: Automation, run: Run): Run {
    let started: { session: string; cwd: string }
    try {
      started = this.startSession(automation)
    } catch (e) {
      return this.finish(run, 'failed', reason(e))
    }
    const recorded = this.record(run, (r) => Object.assign(r, { status: 'running', ...started, dispatched_at: now() }))
    if (run.trigger === 'scheduled') this.emit('started', { automation, run: recorded })
    return recorded
  }

  private startSession(automation: Automation): { session: string; cwd: string } {
    const { agent, workspace, prompt } = automation
    const args = extraArgs.parse(agent, automation.extra_args)
    if (detect.installed(agent) === false) throw new Error(say('err_not_installed', { agent: AgentKind.label(agent) }))
    const folder = Automation.folder(automation)
    const inFolder = automation.workspace_mode === 'existing'
    if (inFolder && !isFolder(folder)) throw new Error(say('err_folder', { path: folder }))
    const sessions = this.sessions(workspace)
    if (!sessions) throw new Error(say('err_not_open'))

    const live = automation.reuse_session ? this.liveSession(automation, sessions) : null
    if (live) {
      sessions.sendToSession(live.id, prompt)
      return { session: live.id, cwd: live.cwd }
    }
    const seat = { role: 'agent', agent, model: automation.model || 'default', effort: 'default', permission: 'inherit', instructions: '' } as const
    const placement = inFolder ? 'main' : 'worktree'
    const session = sessions.startWithArgs({ ...RunSpec.default(), title: automation.name, prompt, seat, placement, cwd: inFolder ? folder : null, is_leader: true, plain: true }, args)
    return { session, cwd: sessions.runs().find((s) => s.id === session)?.cwd ?? folder }
  }

  /** The newest session of its runs that still lives. */
  private liveSession(automation: Automation, sessions: Sessions): { id: string; cwd: string } | null {
    const live = new Map(sessions.runs().filter((s) => RunState.isLive(s.state)).map((s) => [s.id, s]))
    for (const { session } of this.book.runsOf(automation.id)) {
      const found = session === null ? undefined : live.get(session)
      if (found) return found
    }
    return null
  }

  private finish(run: Run, status: 'failed', error: string): Run {
    return this.record(run, (r) => end(r, status, error))
  }

  /** Change a run. When it cannot be saved it still counts here, so that no second one is started. */
  private record(run: Run, set: (run: Run) => void): Run {
    const apply = (book: Book): Run => {
      const present = book.run(run.id) ?? run
      set(present)
      return present
    }
    try {
      return this.change(apply)
    } catch (e) {
      this.tell(e)
      this.unsaved.push(apply)
      return apply(this.book)
    }
  }

  private change<R>(change: (book: Book) => R): R {
    const { book, result } = update((present) => {
      for (const late of this.unsaved) late(present)
      return { book: present, result: change(present) }
    })
    this.unsaved = []
    this.problem = ''
    this.show(book)
    return result
  }

  private reload(): void {
    const stat = fs.statSync(file(), { throwIfNoEntry: false })
    const version = stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : ''
    if (version === this.seen) return
    this.seen = version
    const book = load()
    for (const late of this.unsaved) late(book)
    this.show(book)
  }

  private show(book: Book): void {
    this.book = book
    this.emit('change')
  }

  private tell(e: unknown): void {
    const problem = reason(e)
    if (problem === this.problem) return
    this.problem = problem
    logWarn(`automations: ${problem}`)
    this.emit('problem', problem)
  }

  private sessions(workspace: string): Sessions | null {
    const root = this.host.roots().find((r) => sameFolder(r, workspace))
    return root === undefined ? null : this.host.sessions(root)
  }

  /** The workspaces whose slots or unfinished starts are to be dealt with now. */
  private waiting(): string[] {
    const at = now()
    const starting = new Set(this.book.runs.filter((r) => r.status === 'starting').map((r) => r.automation_id))
    return this.book.automations.filter((a) => starting.has(a.id) || Automation.due(a, at)).map((a) => a.workspace)
  }

  /** Those of `workspaces` that are not open here but in another running Cosmo. */
  private async openElsewhere(workspaces: string[]): Promise<Set<string>> {
    const asked = workspaces.filter((workspace) => !this.sessions(workspace))
    if (asked.length === 0) return new Set()
    const others = (await control.instances()).filter((app) => app.pid !== process.pid).flatMap((app) => app.workspaces)
    return new Set(asked.filter((workspace) => others.some((root) => sameFolder(root, workspace))))
  }

  /** Set the timer for the next time there is something to do. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const at = now()
    const slots = this.book.automations.filter((a) => a.enabled).map((a) => (a.next_run_at > at ? a.next_run_at : at + RETRY_SECS))
    const settling = this.book.runs.filter((r) => r.status === 'running').map((r) => (r.dispatched_at ?? 0) + SETTLE_SECS).filter((t) => t > at)
    const next = Math.min(...slots, ...settling, this.unsaved.length > 0 ? at + RETRY_SECS : Infinity)
    if (next === Infinity) return
    const wait = Math.min(next * 1000 - Date.now(), LONGEST_WAIT_SECS * 1000)
    this.timer = setTimeout(() => this.check(), Math.max(wait, 0))
  }
}

interface Work {
  /** Left starting by a Cosmo that closed. */
  lost: Run[]
  finished: { run: Run; failed: boolean }[]
  due: { automation: Automation; due: Due }[]
}

const isIdle = ({ lost, finished, due }: Work): boolean => lost.length + finished.length + due.length === 0

function end(run: Run, status: 'finished' | 'gated' | 'failed', error: string | null): void {
  Object.assign(run, { status, error, finished_at: now() })
}

/** The session is gone, ended, or waits for the user a while after it got the prompt. */
function hasEnded(session: Pick<RunInfo, 'state' | 'starting'> | undefined, age: number): boolean {
  if (!session || !RunState.isLive(session.state)) return true
  return session.state === 'idle' && !session.starting && age >= SETTLE_SECS
}

const isFolder = (dir: string): boolean => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false
