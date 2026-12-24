import { t } from '../i18n'
import type { Mail } from './mail'
import { Deadlines } from './deadlines'
import { waitsForHelpers } from './delegation'
import type { Run } from './run'
import type { Sessions } from './sessions'
import type { RunState } from './types'
import type { Ways } from './ways'

/** An agent that has not opened its session by then is run in its terminal. */
const OPENS_WITHIN_MS = 60_000

/** Decides the state of a run whose agent Cosmo is connected to. The agent says itself what it does; nothing has to be guessed. */
export class LinkReader {
  constructor(
    private readonly sessions: Sessions,
    private readonly mail: Mail,
    private readonly ways: Ways
  ) {}

  /** Look now. Returns in how many milliseconds to look again when nothing happens before (Infinity: no need). */
  look(run: Run): number {
    const { sessions } = this
    const { proc, info } = run
    const { link } = proc
    if (!link || link.tryWait() !== null || !run.live) return Infinity
    const due = new Deadlines()
    if (!proc.ready) {
      if (due.passed(link.age(), OPENS_WITHIN_MS)) this.ways.fallBack(run, t('link.no_answer'), false)
      else sessions.setState(run, proc.opens_turn ? 'working' : 'idle')
      return due.next
    }
    if (proc.first_text !== null) this.mail.sendFirst(run)
    if (proc.wait_until !== null && proc.wait_until !== Infinity && due.passed(performance.now() - proc.wait_until, 0)) proc.wait_until = null
    sessions.setState(run, this.stateOf(run, waitsForHelpers(sessions, run)))
    if (info.state === 'idle' || (info.state === 'waiting_on_agent' && proc.wait_until === null)) {
      // Its turn is over: what it did not show it took by now, it never will.
      run.chat.giveUpDelivery()
      this.mail.handOver(run)
    }
    return due.next
  }

  private stateOf({ proc }: Run, hasHelpers: boolean): RunState {
    if (proc.asksUser) return 'waiting'
    if (proc.wait_until !== null) return 'waiting_on_agent'
    if (proc.link!.inTurn) return 'working'
    // Its turn is over, but it waits for its helpers.
    return hasHelpers ? 'waiting_on_agent' : 'idle'
  }
}
