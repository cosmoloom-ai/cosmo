import * as git from '../git'
import { newId, now } from '../model'
import { Chat } from '../session'
import { Team } from '../teams'
import { limiter } from '../util/async'
import { reason } from '../util/paths'
import { AgentProcess, Run, type NextStart } from './run'
import type { Sessions } from './sessions'
import { opensTurn, startAgent } from './start'
import { RunState, type RunSpec } from './types'
import { workdirFor } from './workdir'

/** The queue: new runs and sessions that go on wait here for a place among the agents at work, then start. */
export class Launcher {
  /** A process is up. */
  onStarted: (run: Run, proc: AgentProcess) => void = () => {}
  /** A process could not start; the log says why. */
  onFailed: (run: Run, proc: AgentProcess) => void = () => {}

  /** Work that follows other work: whether it may begin, and what it begins with. */
  follows: { mayBegin(run: Run): boolean; begins(run: Run): Promise<string> } = { mayBegin: () => true, begins: () => Promise.resolve('') }

  /** One folder at a time: two new tasks of the same name must not take the same branch. */
  private readonly oneAtATime = limiter(1)

  constructor(private readonly sessions: Sessions) {}

  /** A new run, queued; `prepare` changes it before its agent starts. `id`: when files of it were made before. */
  start(spec: RunSpec, prepare: (run: Run) => void = () => {}, chat = new Chat(), id = newId('r')): Run {
    const text = spec.prompt.trim()
    const seq = text ? chat.push({ type: 'user_message', text }) : null
    const run = Run.create(id, spec, this.sessions.ws.root, chat)
    run.shown_in = seq
    run.asked = git.asking()
    prepare(run)
    this.sessions.add(run)
    this.sessions.touch(run)
    this.pump()
    return run
  }

  /** Start the agent of a session again as `next` says. */
  relaunch(run: Run, next: NextStart): void {
    const last = run.proc
    last.detach()
    run.proc = new AgentProcess(last.program ? last.ended.promise : undefined)
    run.next = next
    run.spec.cwd = run.info.cwd
    run.user_stopped = false
    run.interrupted = false
    run.cut = false
    Object.assign(run.info, { ended: null, stalled: null, hibernated: false, waiting_for: [] })
    this.sessions.setState(run, 'queued')
    this.sessions.touch(run)
    this.pump()
  }

  /** Start the queued runs there is room for. */
  pump(): void {
    for (const run of this.sessions.runs.values()) {
      if (run.info.state === 'queued' && !run.proc.launched && this.mayStart(run)) void this.launch(run)
    }
  }

  private async launch(run: Run): Promise<void> {
    const { sessions } = this
    const { proc, info } = run
    proc.launched = true
    info.starting = true
    sessions.touch(run)
    try {
      await git.askedIf(run.asked, async () => {
        const earlier = run.next.kind === 'fresh' ? await this.follows.begins(run) : ''
        const place = await this.oneAtATime(() => workdirFor(sessions, run.spec))
        proc.cancelled.signal.throwIfAborted()
        Object.assign(info, { cwd: place.cwd, branch: place.branch, started: now() })
        if (place.note !== null) sessions.log(run, `⚠ ${place.note}`)
        sessions.setState(run, opensTurn(run) ? 'working' : 'idle')
        await startAgent(sessions, run, place.fresh, earlier)
      })
    } catch (e) {
      // A run that was stopped or started again meanwhile has nothing to report.
      if (proc.cancelled.signal.aborted) return
      sessions.log(run, `✕ ${reason(e)}`)
      return this.onFailed(run, proc)
    }
    // One without a start signal takes input from now on, and nothing else says so.
    sessions.show(run)
    this.onStarted(run, proc)
  }

  /** Whether a queued run gets a place now. The user's own always do; those with the same parent share the places of its team. */
  private mayStart(run: Run): boolean {
    const { parent } = run.info
    if (parent === null) return true
    if (run.spec.after.length > 0 && !this.follows.mayBegin(run)) return false
    let taken = 0
    for (const other of this.sessions.runs.values()) if (other !== run && other.info.parent === parent && atWork(other)) taken++
    return taken < Team.atOnce(this.sessions.config.teams, this.sessions.get(parent)?.spec.team ?? null)
  }
}

/** In a turn, or about to be: its folder is being made. */
const atWork = ({ info, proc }: Run): boolean => RunState.isBusy(info.state) || (info.state === 'queued' && proc.launched)
