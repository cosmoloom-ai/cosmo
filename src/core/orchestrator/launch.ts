import { Limits } from '../crew'
import * as git from '../git'
import { newId, now } from '../model'
import { Chat } from '../session'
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

  /** One folder at a time: two new tasks of the same name must not take the same branch. */
  private readonly oneAtATime = limiter(1)

  constructor(private readonly sessions: Sessions) {}

  /** A new run, queued; `prepare` changes it before its agent starts. `id`: when files of it were made before. */
  start(spec: RunSpec, prepare: (run: Run) => void = () => {}, chat = new Chat(), id = newId('r')): Run {
    const shown = !spec.prompt.trim() && !spec.plain ? spec.title : spec.prompt
    const seq = shown.trim() ? chat.push({ type: 'user_message', text: shown.trim() }) : null
    const run = Run.create(id, spec, this.sessions.ws.root, chat)
    // A task's first message is the pointer to its brief, not what the user wrote.
    if (spec.plain) run.shown_in = seq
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
    Object.assign(run.info, { ended: null, stalled: null, reported: false, hibernated: false, waiting_for: [] })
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
        const place = await this.oneAtATime(() => workdirFor(sessions, run.spec))
        proc.cancelled.signal.throwIfAborted()
        Object.assign(info, { cwd: place.cwd, branch: place.branch, started: now() })
        if (place.note !== null) sessions.log(run, `⚠ ${place.note}`)
        sessions.setState(run, opensTurn(run) ? 'working' : 'idle')
        await startAgent(sessions, run, place.fresh)
      })
    } catch (e) {
      // A run that was stopped or started again meanwhile has nothing to report.
      if (proc.cancelled.signal.aborted) return
      sessions.log(run, `✕ ${reason(e)}`)
      return this.onFailed(run, proc)
    }
    // One without a start signal takes input from now on, and nothing else says so.
    sessions.show(run)
    sessions.fire('run_started', { run_id: run.id, role: info.role })
    this.onStarted(run, proc)
  }

  /**
   * Whether a queued run gets a place now. A crew's leader always does; its members share the crew's `max_parallel`. Helpers outside
   * a crew share the same limit (a new crew's) under the same top session. The runs above it do not count: they wait for it.
   */
  private mayStart(run: Run): boolean {
    const { sessions } = this
    const crew = sessions.crewOf(run.spec)
    if (crew ? run.spec.is_leader : run.info.parent === null) return true
    const above = sessions.above(run)
    const top = above.at(-1)
    const besides = (r: Run): boolean => (crew ? r.info.crew_id === crew.id && !r.spec.is_leader : r.info.parent !== null && sessions.above(r).at(-1) === top)
    let taken = 0
    for (const r of sessions.runs.values()) if (r !== run && atWork(r) && !above.includes(r.id) && besides(r)) taken++
    return taken < Math.max(1, (crew?.limits ?? Limits.default()).max_parallel)
  }
}

/** In a turn, or about to be: its folder is being made. */
const atWork = ({ info, proc }: Run): boolean => RunState.isBusy(info.state) || (info.state === 'queued' && proc.launched)
