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
/** One whose own helper is done begins a turn for that within a moment. One that says nothing for so long does not. */
const GOES_ON_WITHIN_MS = 5000
/** A turn that an agent began by itself, and does not say the end of, is over after this long without a word. */
const ENDS_QUIETLY_MS = 15_000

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
    if (link.endsQuietly && due.passed(link.quietFor(), ENDS_QUIETLY_MS)) link.wentQuiet()
    sessions.setState(run, this.stateOf(run, waitsForHelpers(sessions, run), due))
    if (info.state === 'idle' || (info.state === 'waiting_on_agent' && proc.wait_until === null)) {
      // Its turn is over: what it did not show it took by now, it never will.
      run.chat.giveUpDelivery()
      this.mail.handOver(run)
    }
    return due.next
  }

  private stateOf({ proc }: Run, hasHelpers: boolean, due: Deadlines): RunState {
    const link = proc.link!
    if (proc.asksUser) return 'waiting'
    if (proc.wait_until !== null) return 'waiting_on_agent'
    if (link.inTurn) return 'working'
    // Its turn is over, but it waits for its helpers, or is about to go on with what one of its own found.
    return hasHelpers || (link.goesOn && !due.passed(link.quietFor(), GOES_ON_WITHIN_MS)) ? 'waiting_on_agent' : 'idle'
  }
}
