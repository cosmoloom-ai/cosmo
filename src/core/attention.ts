import type { RunInfo, RunState } from './orchestrator/types'

/**
 * Which agent sessions want the user's eyes.
 *
 * Unseen work: a session whose turn ends while nobody looks at it is flagged until the user opens it. Looking means that it
 * is the session on screen and the window has the keyboard. One found resting was never at work here, so it is not flagged.
 *
 * Notices: a session that starts to ask something, and one whose turn ends, are worth telling.
 *
 * Urgency: a group of sessions shows its most urgent one, and "next agent" goes from the most to the least urgent.
 */

/**
 * How much a session wants attention, the most urgent last. `idle`: stopped or never started · `done`: its turn is over and
 * the user saw it · `unseen`: it ended while the user was elsewhere · `error`: failed, or seems stuck · `needs_you`: waits for
 * an answer, an approval or a prompt on its screen.
 */
const LEVELS = ['idle', 'done', 'working', 'unseen', 'error', 'needs_you'] as const
export type Level = (typeof LEVELS)[number]

export const Level = {
  /** One that seems stuck is an error, whatever its state says. */
  of: (run: Pick<RunInfo, 'state' | 'stalled' | 'unseen'>): Level => (run.stalled === null ? Level.ofState(run.state, run.unseen) : 'error'),

  /** Also for an agent started by hand in a terminal. */
  ofState(state: RunState, unseen: boolean): Level {
    switch (STAGES[state]) {
      case 'asking':
        return 'needs_you'
      case 'resting':
        return unseen ? 'unseen' : 'done'
      case 'busy':
        return 'working'
      case 'off':
        // A queued one is about to work.
        return state === 'queued' ? 'working' : state === 'failed' ? 'error' : 'idle'
    }
  }
}

const rank = (level: Level): number => LEVELS.indexOf(level)

/** The most urgent level among `runs`; null for none. */
export const rollup = (runs: Iterable<Pick<RunInfo, 'state' | 'stalled' | 'unseen'>>): Level | null => LEVELS[Math.max(-1, ...Array.from(runs, (run) => rank(Level.of(run))))] ?? null

/**
 * The session after (or before) `current`, the most urgent first and equals in the order of `list`, round and round.
 * Without a current one it starts with the most urgent going forward, with the least going back. Null for an empty list.
 */
export function cycle(list: readonly (readonly [id: string, level: Level])[], current: string | null, forward: boolean): string | null {
  const ranked = [...list].sort((a, b) => rank(b[1]) - rank(a[1])).map(([id]) => id)
  const here = current === null ? -1 : ranked.indexOf(current)
  const to = here < 0 ? (forward ? 0 : -1) : (here + (forward ? 1 : -1)) % ranked.length
  return ranked.at(to) ?? null
}

/** What a run state means here. */
type Stage = 'busy' | 'asking' | 'resting' | 'off'

const STAGES: Record<RunState, Stage> = {
  working: 'busy', waiting_on_agent: 'busy', waiting: 'asking', idle: 'resting', done: 'resting', queued: 'off', failed: 'off', stopped: 'off'
}

/** A change in a session the user may want to hear about. */
export interface Notice {
  run_id: string
  kind: 'needs_you' | 'finished'
  /** It was the session on screen when it happened… */
  on_screen: boolean
  /** …and the window had the keyboard. */
  focused: boolean
}

export const Notice = {
  /** A toast is for a session the user cannot see. */
  toast: (notice: Notice): boolean => !notice.on_screen,
  /** A question always rings; a finished turn unless the user is looking at it. */
  sound: (notice: Notice): boolean => notice.kind === 'needs_you' || !(notice.on_screen && notice.focused)
}

/** Follows the states of a set of sessions. */
export class Attention {
  private readonly tracks = new Map<string, { state: RunState; unseen: boolean }>()
  private shown: ReadonlySet<string> = new Set()
  private focused = true
  private notices: Notice[] = []

  /** The state of a session now. The first one seen is only remembered. `quiet`: what it finishes goes to another agent and not to the user. */
  observe(id: string, state: RunState, quiet = false): void {
    const track = this.tracks.get(id)
    if (!track) return void this.tracks.set(id, { state, unseen: false })
    if (track.state === state) return
    const [was, is] = [STAGES[track.state], STAGES[state]]
    track.state = state
    if (is === 'resting') {
      if (was !== 'busy' && was !== 'asking') return
      if (quiet) return
      track.unseen = !(this.shown.has(id) && this.focused)
      this.notify(id, 'finished')
      return
    }
    track.unseen = false
    if (is === 'asking' && was !== 'asking') this.notify(id, 'needs_you')
  }

  private notify(id: string, kind: Notice['kind']): void {
    this.notices.push({ run_id: id, kind, on_screen: this.shown.has(id), focused: this.focused })
  }

  /**
   * The session on screen (null: none), and whether a window has the keyboard. Returns whether that cleared its flag.
   * `beside`: sessions on screen in windows of their own.
   */
  setViewing(id: string | null, focused: boolean, beside: readonly string[] = []): boolean {
    this.shown = new Set(id === null ? beside : [id, ...beside])
    this.focused = focused
    return id !== null && focused && this.markSeen(id)
  }

  /** The user opened the session; returns whether it was unseen. */
  markSeen(id: string): boolean {
    const track = this.tracks.get(id)
    if (!track?.unseen) return false
    track.unseen = false
    return true
  }

  isUnseen(id: string): boolean {
    return this.tracks.get(id)?.unseen ?? false
  }

  /** The session is gone, and its notices with it. */
  forget(id: string): void {
    this.tracks.delete(id)
    this.notices = this.notices.filter((notice) => notice.run_id !== id)
  }

  /** The notices since the last call, oldest first. */
  takeNotices(): Notice[] {
    return this.notices.splice(0)
  }
}
