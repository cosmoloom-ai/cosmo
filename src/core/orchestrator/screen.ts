import { tf } from '../i18n'
import { AgentKind } from '../providers'
import type { Activity, TermSession } from '../term'
import { Deadlines } from './deadlines'
import { waitsForHelpers } from './delegation'
import type { LiveChanges } from './live_changes'
import type { Mail } from './mail'
import { type Permissions, screenRequest } from './permissions'
import { since, type Run } from './run'
import { statusLine } from './screen_text'
import type { Sessions } from './sessions'
import { RunState } from './types'

/** A starting agent's screen has settled after this without output. */
const SETTLED_MS = 1200
/** An agent that never stops drawing gets its first message by then. */
const SETTLED_AT_LATEST_MS = 20_000
/** Without a word from Claude's hooks by then, its screen decides. */
const HOOK_GRACE_MS = 30_000
/** A prompt on the screen becomes a card after this. */
const PROMPT_SHOWS_MS = 700
/** A screen idle for this long inside a turn means that the turn is over. */
const IDLE_AFTER_MS = 5000
/** An agent takes a typed message within this; one whose record says so may be slow to start its turn. */
const TAKES_MESSAGE_MS = 3000
const CONFIRMS_MS = 15_000
/** An agent at rest for this long gets what waits for it. */
const REST_MS = 1500
/** "Working" that only recent output speaks for is looked at again. */
const OUTPUT_SPEAKS_MS = 3000
/** Lines of the screen shown on the card of a prompt. */
const CARD_LINES = 10

/**
 * What an agent does by its own turn signals (Claude's hooks, the turn records of others) and its screen. A dialog always means that
 * it waits for the user. After a turn it is idle whatever the screen shows, since a footer or a reply can look like work. Inside one it
 * works, unless the screen has been `idleFor` long: a turn stopped with Esc has no end signal.
 */
export function turnActivity(inTurn: boolean | null, screen: Activity, idleForLong: boolean): Activity {
  if (screen === 'blocked' || inTurn === null) return screen
  if (!inTurn) return 'idle'
  return screen === 'idle' && idleForLong ? 'idle' : 'working'
}

/** Reads the terminal of a live agent: the state of its run, prompts only the screen shows, and when it can take what waits for it. */
export class ScreenReader {
  constructor(
    private readonly sessions: Sessions,
    private readonly permissions: Permissions,
    private readonly live: LiveChanges,
    private readonly mail: Mail
  ) {}

  /** Look now. Returns in how many milliseconds to look again when nothing happens before (Infinity: no need). */
  look(run: Run): number {
    const { proc, info } = run
    const term = proc.running
    if (!term || !run.live) return Infinity
    const due = new Deadlines()
    const [activity, shown] = term.reading()
    const lines = term.lines()
    this.describe(run, lines)
    if ((!proc.ready || proc.first_text !== null) && this.starting(run, term, activity, due)) return due.next

    this.promptCard(run, activity, lines, due)
    proc.shows_idle = activity === 'idle' && shown ? (proc.shows_idle ?? performance.now()) : null
    const idleFor = activity === 'idle' ? Math.max(term.quietFor() ?? 0, proc.shows_idle === null ? 0 : since(proc.shows_idle)) : null
    if (activity === 'working' && !shown) due.passed(term.quietFor(), OUTPUT_SPEAKS_MS)
    this.waitOver(run, idleFor, due)
    this.sessions.setState(run, this.stateOf(run, activity, idleFor, due))
    this.showPrompt(run, info.state === 'waiting' && proc.hooks_active && proc.asks.size === 0 && proc.requests.length === 0)

    this.live.apply(run)
    const rests = info.state === 'idle' || (info.state === 'waiting_on_agent' && proc.wait_until === null)
    if (rests && due.passed(since(proc.state_since), REST_MS)) {
      run.chat.giveUpDelivery()
      this.mail.handOver(run)
    }
    return due.next
  }

  private describe(run: Run, lines: readonly string[]): void {
    const { info } = run
    const line = statusLine(lines)
    if (line === null || line === info.last_line) return
    info.last_line = line
    this.sessions.show(run)
  }

  private showPrompt(run: Run, shows: boolean): void {
    if (run.info.screen_prompt === shows) return
    run.info.screen_prompt = shows
    this.sessions.show(run)
  }

  /**
   * An agent that starts: is its UI up? Claude says so itself; the others are ready once their screen settles without a prompt (Claude
   * too, when its hook never comes). Until then a prompt (folder trust, a sign-in, a menu) needs the user, who sees the terminal
   * instead of a card. Then a first message its command line does not take is typed. True while it still starts.
   */
  private starting(run: Run, term: TermSession, activity: Activity, due: Deadlines): boolean {
    const { sessions } = this
    const { proc, info } = run
    const asks = activity === 'blocked' || term.asks()
    // One that keeps its first composer editable while it starts, and animates it, never goes quiet but takes a message.
    const settled =
      !asks &&
      ((run.abilities.early_composer && term.showsComposer()) || due.passed(term.quietFor(), SETTLED_MS) || due.passed(term.age(), SETTLED_AT_LATEST_MS))
    if (settled && (proc.ready || !proc.hooked || due.passed(term.age(), HOOK_GRACE_MS))) {
      sessions.ready(run)
      const { first_text } = proc
      if (first_text === null) return false
      proc.first_text = null
      proc.sent_at = performance.now()
      term.sendPrompt(first_text)
      return false
    }
    if (!proc.ready && !info.starting) {
      info.starting = true
      sessions.show(run)
    }
    const waits = asks || proc.asksUser
    sessions.setState(run, waits ? 'waiting' : proc.wait_until !== null ? 'waiting_on_agent' : proc.opens_turn ? 'working' : 'idle')
    this.showPrompt(run, asks)
    return true
  }

  /** Agents without permission hooks show their prompts only on the screen: a card for one that stays. */
  private promptCard(run: Run, activity: Activity, lines: readonly string[], due: Deadlines): void {
    const { proc, info } = run
    const shows = activity === 'blocked'
    this.permissions.follow(run, shows, due)
    if (proc.hooks_active || proc.wait_until !== null || proc.requests.length > 0) return
    if (!shows) return void (proc.shows_prompt = null)
    proc.shows_prompt ??= performance.now()
    if (!due.passed(since(proc.shows_prompt), PROMPT_SHOWS_MS)) return
    const detail = lines.filter((line) => line.trim()).slice(-CARD_LINES).join('\n')
    this.permissions.ask(run, screenRequest(), tf('permission.waits_for_you', { agent: AgentKind.label(info.agent) }), detail, false)
    // It may be gone by the next look.
    this.permissions.follow(run, true, due)
  }

  /** `cosmo wait` no longer holds the run past its own time (it was killed), or, when it named none, once the agent sits at its prompt. */
  private waitOver({ proc }: Run, idleFor: number | null, due: Deadlines): void {
    if (proc.wait_until === null) return
    const over = proc.wait_until === Infinity ? due.passed(idleFor, IDLE_AFTER_MS) : due.passed(performance.now() - proc.wait_until, 0)
    if (over) proc.wait_until = null
  }

  private stateOf(run: Run, activity: Activity, idleFor: number | null, due: Deadlines): RunState {
    const { proc } = run
    const waits = waitsForHelpers(this.sessions, run)
    if (proc.asksUser) return 'waiting'
    if (proc.wait_until !== null) return 'waiting_on_agent'
    if (proc.sent_at !== null) {
      // It got a message a moment ago: still at rest, or no word of a new turn, means that it has not taken it yet.
      const taken = activity === 'blocked' || (activity === 'working' && proc.in_turn !== false)
      if (!taken && !due.passed(since(proc.sent_at), run.chat.awaitsDelivery() ? CONFIRMS_MS : TAKES_MESSAGE_MS)) return 'working'
      proc.sent_at = null
    }
    switch (turnActivity(proc.in_turn, activity, proc.in_turn === true && due.passed(idleFor, IDLE_AFTER_MS))) {
      case 'blocked':
        return 'waiting'
      case 'working':
        return 'working'
      case 'idle':
        // Its turn is over, but it waits for its helpers.
        return waits ? 'waiting_on_agent' : 'idle'
    }
  }
}
