import { lookup } from './foreground'

/**
 * Agents telling Cosmo about themselves (`cosmo pane report-agent`, `report-agent-session`, `release-agent`, and the
 * `agent.report` / `agent.release` control methods).
 *
 * An agent's hook or plugin, named by a stable `source` such as `cosmo:pi`, reports the state of the agent running in a terminal.
 * The first source to report holds the terminal: what it says beats what the screen shows, and no other source is listened to
 * until the holder lets go or the shell is back at its prompt.
 *
 * Reports may carry a number, which must keep growing per source, so a slow hook cannot overwrite what a later one said. Once a
 * source has sent a number, its reports without one are dropped too.
 */

export type ReportState = 'idle' | 'working' | 'blocked' | 'unknown'

/** Every word a report may use. A finished turn (`done`) waits for the next prompt. */
const WORDS = new Map<string, ReportState>([
  ['idle', 'idle'],
  ['done', 'idle'],
  ['working', 'working'],
  ['busy', 'working'],
  ['blocked', 'blocked'],
  ['waiting', 'blocked'],
  ['unknown', 'unknown']
])

export const ReportState = {
  parse: (word: string): ReportState | null => WORDS.get(word.trim().toLowerCase()) ?? null
}

/** The source holding a terminal and its latest word. */
export interface Authority {
  source: string
  agent: string
  state: ReportState
  message: string | null
  session_id: string | null
  /** When it came (`performance.now()`). */
  at: number
}

/** A report answered with an error, unlike one that is merely dropped. */
export class Refused extends Error {
  constructor(
    readonly kind: 'invalid_source' | 'invalid_agent',
    message: string
  ) {
    super(message)
  }
}

/** Longest source name, in characters. */
const SOURCE_LIMIT = 80

function sourceName(raw: string): string {
  const name = raw.trim()
  if (!name) throw new Refused('invalid_source', 'source must not be empty')
  if ([...name].length > SOURCE_LIMIT) throw new Refused('invalid_source', `source must be at most ${SOURCE_LIMIT} characters`)
  return name
}

function agentName(raw: string): string {
  const name = normalizeAgent(raw)
  if (name === null) throw new Refused('invalid_agent', 'agent must not be empty')
  return name
}

/** A known agent's own label (`Claude-Code` → `claude`), else the name itself; null when it is blank. */
export function normalizeAgent(agent: string): string | null {
  const name = agent.trim()
  return name ? (lookup(name) ?? name) : null
}

/** Everything one terminal has been told. */
export class Reports {
  /** Highest number accepted, per source. */
  private marks = new Map<string, number>()
  private holder: Authority | null = null
  /** A session id reported without a state. */
  private looseSession: string | null = null

  /** Whether a report numbered `seq` (or without a number) from `source` would be taken now. */
  isNewer(source: string, seq: number | null): boolean {
    const mark = this.marks.get(source)
    return mark === undefined || (seq !== null && seq > mark)
  }

  private admit(source: string, seq: number | null): boolean {
    if (!this.isNewer(source, seq)) return false
    if (seq !== null) this.marks.set(source, seq)
    return true
  }

  /**
   * A state report; `detected` is the agent found running in the terminal. False: dropped (older, another holder, or it names a
   * known agent other than the one running). Throws `Refused`.
   */
  report(
    source: string,
    agent: string,
    state: ReportState,
    message: string | null,
    sessionId: string | null,
    seq: number | null,
    detected: string | null
  ): boolean {
    const from = sourceName(source)
    const name = agentName(agent)
    if (this.holder && this.holder.source !== from) return false
    const known = lookup(name)
    if (detected && known && detected !== known) return false
    if (!this.admit(from, seq)) return false
    // The same agent's earlier id stays when this report has none.
    const kept = this.holder?.agent === name ? this.holder.session_id : null
    this.holder = { source: from, agent: name, state, message: message || null, session_id: sessionId || kept, at: performance.now() }
    return true
  }

  /** The agent's own session id, without a state. */
  reportSession(source: string, agent: string, sessionId: string, seq: number | null): boolean {
    const from = sourceName(source)
    const name = agentName(agent)
    if (!sessionId.trim() || !this.admit(from, seq)) return false
    if (this.holder?.source === from && this.holder.agent === name) this.holder = { ...this.holder, session_id: sessionId }
    this.looseSession = sessionId
    return true
  }

  /** The holder lets go of the terminal. Returns whether it did. */
  release(source: string, agent: string, seq: number | null): boolean {
    const from = source.trim()
    const holds = this.holder?.source === from && this.holder.agent === normalizeAgent(agent)
    return holds && this.admit(from, seq) && this.shellReturned()
  }

  /** The shell is back at its prompt: whatever agent held the terminal is gone. Returns whether one did. */
  shellReturned(): boolean {
    const held = this.holder !== null
    this.holder = null
    this.looseSession = null
    return held
  }

  authority(): Authority | null {
    return this.holder
  }

  /** The agent's own session id, from a state or a session report. */
  sessionId(): string | null {
    return this.holder?.session_id ?? this.looseSession
  }
}
