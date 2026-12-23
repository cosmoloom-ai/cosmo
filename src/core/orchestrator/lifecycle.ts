import fsp from 'node:fs/promises'
import * as bus from '../bus'
import * as coordinator from '../coordinator'
import { AppConfig } from '../config'
import * as crews from '../crew'
import { Seat } from '../crew'
import * as git from '../git'
import { t, tf } from '../i18n'
import * as inbox from '../inbox'
import type { Link } from '../link/link'
import { newId, now } from '../model'
import { AgentKind } from '../providers'
import { carryText } from '../session/fork'
import { handoffPrompt } from '../session/history'
import { logWarn } from '../store'
import * as tasks from '../tasks'
import { sleep } from '../util/async'
import { inside, reason } from '../util/paths'
import type { Launcher } from './launch'
import type { Mail } from './mail'
import type { Permissions } from './permissions'
import { carryFile, removeFiles } from './records'
import { type Run, since, validSessionId } from './run'
import type { Sessions } from './sessions'
import type { Snapshots } from './snapshots'
import { turnsOf } from './turns'
import { RunSpec } from './types'

/** Agents that come back by themselves start this far apart, so that a dozen do not start in one instant. */
const RESTORE_STAGGER_MS = 100
/** An agent that resumes after it was cut off in the middle of a turn. */
const AFTER_A_CUT =
  'You were cut off in the middle of your work. Your last command may have finished or may still run: check before you repeat it. Then go on.'
/** At most so often in so long. */
const MOST_TOLD = 3
const TOLD_WITHIN_SECS = 600
/** Between two keys that mean something only one after the other. */
const BETWEEN_KEYS_MS = 100
/** A connected agent ends its turn within this when it is told to. */
const STOPS_WITHIN_MS = 3000
/** How much of a conversation another agent gets when it takes over. */
const HANDOFF_CHARS = 12_000
/** How long the files of a removed run wait for its process to end. */
const ENDS_WITHIN_MS = 10_000

let nextRestore = 0

/** How long the next agent that comes back waits, across all workspaces. */
function restoreDelay(): number {
  const at = performance.now()
  const slot = Math.max(at, nextRestore)
  nextRestore = slot + RESTORE_STAGGER_MS
  return slot - at
}

/** Starts, ends and restarts sessions as the user asks. */
export class Lifecycle {
  /** Removals still waiting for a process to end. */
  private readonly removing = new Set<Promise<void>>()

  constructor(
    private readonly sessions: Sessions,
    private readonly launcher: Launcher,
    private readonly permissions: Permissions,
    private readonly mail: Mail,
    private readonly snapshots: Snapshots
  ) {}

  // ---- new sessions ----

  /** Start a task with its crew's leader, its own agent, or the default one. */
  startTask(id: string): Run {
    const { ws, config } = this.sessions
    const task = tasks.load(ws.store).find((one) => one.id === id)
    if (!task) throw new Error(t('session.task_gone'))
    const crew = task.crew === null ? undefined : crews.load(ws.store).find((one) => one.id === task.crew)
    const criteria = task.criteria.length > 0 ? `\n\nDone means:\n${task.criteria.map(({ text }) => `- ${text}`).join('\n')}` : ''
    const implemented = task.requirements.length > 0 ? `\n\nImplements: ${task.requirements.join(', ')}` : ''
    tasks.setStatus(ws.store, id, 'doing')
    ws.events.bump('tasks', [id])
    return this.launcher.start({
      ...RunSpec.default(),
      title: task.title,
      prompt: `${task.detail}${criteria}${implemented}`,
      seat: { ...(crew?.leader ?? task.agent ?? AppConfig.defaultSeat(config, 'agent')) },
      crew_id: crew?.id ?? null,
      task_id: id,
      placement: task.placement,
      is_leader: true
    })
  }

  /** Start a session that resumes a conversation the agent keeps on disk; its chat is read from `source` from the start. */
  startResumed(agent: AgentKind, session: string, source: string, cwd: string, title: string): Run {
    if (!validSessionId(session)) throw new Error(`not a session id: ${session}`)
    if (AgentKind.spec(agent).resume === null) throw new Error(`${AgentKind.label(agent)} cannot resume a conversation`)
    const spec = { ...RunSpec.default(), title, seat: { ...Seat.default(), agent }, cwd, is_leader: true, plain: true }
    return this.launcher.start(spec, (run) => {
      run.info.session = session
      run.source = [source, 0]
      run.next = { kind: 'resume', session, text: '' }
    })
  }

  /** A new session of another agent goes on with this conversation in the same folder; this one stays as it is. */
  async handoff(run: Run, agent: AgentKind): Promise<Run> {
    const { info, spec } = run
    const turns = turnsOf(run.chat.entries())
    if (turns.length === 0) throw new Error(t('handoff.empty'))
    // Where git cannot tell, or may not run, the next agent looks for itself.
    const files = await git.sessionChanges(info.cwd, null).catch(() => [])
    const id = newId('r')
    const whole = carryFile(this.sessions.ws.store, id)
    await fsp.writeFile(whole, carryText(info.title, turns, Infinity, Infinity))
    const seat: Seat = { ...spec.seat, agent, role: 'lead', ...(spec.seat.agent !== agent && { model: 'default', effort: 'default' }) }
    const about = { cwd: info.cwd, branch: info.branch, plan: run.chat.latestPlan(), files: files.map((file) => file.path), whole }
    const prompt = handoffPrompt(about, turns, HANDOFF_CHARS)
    const title = tf('handoff.title', { title: info.title })
    return this.launcher.start({ ...RunSpec.default(), title, prompt, seat, cwd: info.cwd, is_leader: true, plain: true }, undefined, undefined, id)
  }

  // ---- ends ----

  /** The user stops a session: it does not come back by itself. */
  stop(run: Run): void {
    run.user_stopped = true
    run.interrupted = false
    run.cut = false
    this.sessions.openQueue(run)
    if (run.live) this.sessions.announceEnd(run, 'stopped')
    this.end(run, t('chat.stopped'))
  }

  /** End the running turn; the session stays, and what waits for its agent waits for the user. */
  async interrupt(run: Run): Promise<void> {
    const { proc, info } = run
    const atWork = info.state === 'working' || info.state === 'waiting' || proc.wait_until !== null
    // At rest the same key means something else.
    if (!atWork || !proc.alive) return
    if (proc.link) return this.interruptLink(run, proc.link)
    const { interrupt } = run.abilities
    if (interrupt.length === 0) throw new Error(tf('chat.cannot_interrupt', { agent: AgentKind.label(info.agent) }))
    run.chat.setQueuePaused(true)
    proc.interrupted = true
    for (const [i, key] of interrupt.entries()) {
      if (i > 0) await sleep(BETWEEN_KEYS_MS)
      proc.running?.write(key)
    }
  }

  /** One that does not listen is stopped at the second try and comes back with its conversation. */
  private interruptLink(run: Run, link: Link): void {
    const { proc, info } = run
    run.chat.setQueuePaused(true)
    proc.interrupted = true
    const isStuck = proc.stop_asked !== null && since(proc.stop_asked) > STOPS_WITHIN_MS
    if (!isStuck || info.session === null || !this.sessions.resumable(run)) {
      proc.stop_asked ??= performance.now()
      return link.interrupt()
    }
    this.end(run, t('chat.interrupted'))
    this.launcher.relaunch(run, { kind: 'resume', session: info.session, text: '' })
  }

  /** Stop an agent that does nothing and keep its conversation: opening the session brings it back. */
  hibernate(run: Run): void {
    run.interrupted = false
    run.info.hibernated = true
    this.end(run, t('chat.hibernated'))
  }

  private end(run: Run, note: string): void {
    const { sessions, permissions } = this
    const { proc, info } = run
    proc.kill()
    if (!run.live) return sessions.touch(run)
    permissions.expire(run)
    run.chat.finishRunningTools()
    run.chat.giveUpDelivery()
    sessions.note(run, note)
    Object.assign(info, { starting: false, screen_prompt: false, stalled: null, waiting_for: [] })
    sessions.setState(run, 'stopped')
    // What it wrote last still comes into the chat.
    void proc.reader?.finish()
    sessions.updateResumable(run)
  }

  /**
   * Remove a session for good with the helpers below it: their agents end, and their files in `.cosmo` and their file snapshots go.
   * Worktrees, branches, tasks and the agents' own conversations stay. Returns the ids of the removed runs.
   */
  remove(run: Run): string[] {
    const { sessions } = this
    const gone = [run, ...[...sessions.runs.values()].filter((one) => sessions.above(one).includes(run.id))]
    const ids = new Set(gone.map((one) => one.id))
    for (const one of gone) {
      if (one.live) this.stop(one)
      sessions.drop(one)
      const job: Promise<void> = this.wipe(one)
        .catch((e: unknown) => logWarn(`removing session ${one.id}: ${reason(e)}`))
        .finally(() => this.removing.delete(job))
      this.removing.add(job)
    }
    // Nobody waits any more for an answer to what they asked.
    sessions.changeInbox((store) =>
      inbox.updateWhere(store, (item) => item.state === 'open' && item.run_id !== null && ids.has(item.run_id), (item) => void (item.state = 'archived'))
    )
    return [...ids]
  }

  private async wipe(run: Run): Promise<void> {
    const { sessions } = this
    const { store } = sessions.ws
    const wipeFiles = (): void => {
      removeFiles(store, run.id)
      bus.forgetRun(store, run.id)
      coordinator.forgetRun(store, run.id)
    }
    await sessions.saver.forget(run)
    wipeFiles()
    await this.snapshots.forget(run)
    if (!run.proc.program || run.proc.over) return
    // Until it is gone its hooks may write.
    await Promise.race([run.proc.ended.promise, sleep(ENDS_WITHIN_MS)])
    wipeFiles()
  }

  /** Removals are complete. */
  async settled(): Promise<void> {
    await Promise.all(this.removing)
  }

  // ---- coming back ----

  /** Whether opening this session brings its agent back: it ended, and not by the user's Stop. */
  wantsReopen(run: Run): boolean {
    return !run.user_stopped && !run.live
  }

  /**
   * Bring the agent of an ended session back without a message, so that no turn is spent; with `tell`, one that was cut off in a turn is
   * told to look at what it did last before it goes on. A plain session with nothing to resume starts anew; a task does not, as that would
   * do its brief again. Returns whether it was started.
   */
  reopen(run: Run, tell = false): boolean {
    const { sessions } = this
    if (run.live) return false
    const why = sessions.cannotStart(run)
    if (why !== null) {
      sessions.note(run, why)
      sessions.log(run, `✕ ${why}`)
      return false
    }
    const { session } = run.info
    const resumes = session !== null && sessions.resumable(run)
    if (!resumes && !run.spec.plain) return false
    const text = resumes && tell && this.mayTell(run) ? AFTER_A_CUT : ''
    sessions.note(run, text ? t('chat.reopened_told') : t('chat.reopened'))
    this.launcher.relaunch(run, resumes ? { kind: 'resume', session, text } : { kind: 'restart', text: '' })
    return true
  }

  /** An agent that is cut off again and again (its machine crashes) is not asked to go on every time. */
  private mayTell(run: Run): boolean {
    if (!run.cut || run.limit !== null) return false
    run.told = run.told.filter((at) => now() - at < TOLD_WITHIN_SECS)
    if (run.told.length >= MOST_TOLD) return false
    run.told.push(now())
    return true
  }

  /** The user starts an ended session's agent again, with its brief when it is a task with nothing to resume. */
  restart(run: Run): void {
    if (run.live) throw new Error(t('session.running'))
    this.mail.requireFolder(run)
    if (this.reopen(run)) return
    this.sessions.note(run, tf('chat.started_again', { agent: AgentKind.label(run.info.agent) }))
    this.launcher.relaunch(run, { kind: 'restart', text: '' })
  }

  /** The sessions that ran when Cosmo last quit come back, one after the other; `tell`: as in `reopen`. Returns how many. */
  resumeInterrupted(tell: boolean): number {
    if (!this.sessions.config.resume_agents_on_restore) return 0
    const interrupted = [...this.sessions.runs.values()].filter((run) => run.interrupted && !run.live)
    return interrupted.filter((run) => {
      run.start_delay = restoreDelay()
      const started = this.reopen(run, tell)
      if (!started) run.start_delay = 0
      return started
    }).length
  }

  /** Every agent in `folder` stops until its session is opened. One that could not resume its conversation is stopped for good. */
  sleepIn(folder: string): number {
    const { sessions } = this
    const there = [...sessions.live()].filter((run) => inside(run.info.cwd, folder))
    const [resumable, others] = [there.filter((run) => sessions.resumable(run)), there.filter((run) => !sessions.resumable(run))]
    others.forEach((run) => this.stop(run))
    resumable.forEach((run) => this.hibernate(run))
    return resumable.length
  }
}
