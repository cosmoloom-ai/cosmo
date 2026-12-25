import { isDeepStrictEqual } from 'node:util'
import { Attention, Level, type Notice } from './attention'
import { catalogueLabel, forLabel } from './detect'
import { type Foreground, probe } from './foreground'
import { agentByName } from './orchestrator/agent_name'
import { RunInfo, type RunState } from './orchestrator/types'
import { AgentKind } from './providers'
import type { Shell } from './shells/shell'
import { logWarn } from './store'
import type { Activity, TermSession } from './term'
import { Emitter } from './util/emitter'
import { reason } from './util/paths'
import { type Coalesced, coalesce } from './util/timing'

/** The wait before the processes are looked at again; it grows by this much with every look that found nothing new. */
const PROBE_MS = 500
const PROBE_MAX_MS = 1_500
/** The table of processes a look reads may be this old. */
const TABLE_MS = 1_000
/** Only a look this long after the last output tells for sure. */
const PROBE_SURE_MS = TABLE_MS + 200
/** A screen that keeps changing is read this often. */
const READ_MS = 150
/** "Working" that only recent output speaks for is looked at again. */
const OUTPUT_SPEAKS_MS = 3_000

/** An agent in a terminal: one the user started by hand, or one that reports itself (`cosmo pane report-agent`). */
export interface ShellAgent {
  /** Its name in the screen rules (`claude`, `agy`), or a reporter's own. */
  label: string
  /** The agent of Cosmo's catalogue; null: one it does not know. */
  kind: AgentKind | null
  state: RunState
  /** Its process, when it was found in the foreground. */
  process: string | null
  pid: number | null
  /** Named by `COSMO_AGENT` on a wrapper. */
  hinted: boolean
  /** Who reports for it. */
  reporter: string | null
  /** The reporter's words (why it is blocked). */
  message: string | null
  session_id: string | null
  cwd: string
}

/** A terminal that is followed. */
interface Followed {
  shell: Shell
  session: TermSession
  agent: ShellAgent | null
  /** What its shell runs, as last seen. */
  foreground: Foreground | null
  /** That was so at this time for sure (`performance.now()`). */
  seen_at: number
  read: Coalesced
  again: NodeJS.Timeout | undefined
  off: () => void
}

interface ShellAgentsEvents {
  /** The agent of this terminal came, went or changed. */
  change: string
  notice: Notice
}

const STATES: Record<Activity, RunState> = { working: 'working', blocked: 'waiting', idle: 'idle' }

/** Whether the shell was seen back at its prompt after an agent reported itself. One that just started reports before it is seen. */
const hasLeft = ({ session, foreground, seen_at }: Followed): boolean => foreground?.kind === 'shell' && seen_at > (session.reports().authority()?.at ?? Infinity)

/** The agent of the catalogue whose screen rules have this name, else one known by it. */
export const kindOf = (label: string): AgentKind | null => AgentKind.all().find((kind) => catalogueLabel(kind) === label) ?? agentByName(label)

/**
 * The agents in a workspace's plain terminals, followed with their state like sessions. What a program prints is when things
 * change: only then are the processes and the screen read, so quiet terminals cost nothing.
 */
export class ShellAgents extends Emitter<ShellAgentsEvents> {
  private readonly terminals = new Map<string, Followed>()
  private readonly attention = new Attention()
  private timer: NodeJS.Timeout | undefined
  private probing = false
  private last_output = 0
  /** Looks in a row that found nothing new. */
  private quiet = 0

  /** Follow a terminal whose shell runs, until `leave`. */
  follow(shell: Shell, session: TermSession): void {
    const read = coalesce(() => this.look(one), 0, READ_MS)
    const off = session.on('change', () => {
      this.last_output = performance.now()
      this.probeSoon()
      read()
    })
    const one: Followed = { shell, session, agent: null, foreground: null, seen_at: 0, read, again: undefined, off }
    this.terminals.set(shell.id, one)
    this.last_output = performance.now()
    this.quiet = 0
    this.probeSoon()
  }

  leave(id: string): void {
    const one = this.terminals.get(id)
    if (!one) return
    this.terminals.delete(id)
    one.off()
    one.read.cancel()
    clearTimeout(one.again)
    this.attention.forget(id)
    if (!this.terminals.size) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  get(id: string): ShellAgent | null {
    return this.terminals.get(id)?.agent ?? null
  }

  isUnseen(id: string): boolean {
    return this.attention.isUnseen(id)
  }

  /** How urgent the agent of a terminal is; null: it has none. */
  level(id: string): Level | null {
    const agent = this.get(id)
    return agent && Level.ofState(agent.state, this.isUnseen(id))
  }

  /** The agent of a terminal as a session, for notices and toasts; null also for one that is not in the catalogue. */
  run(id: string): RunInfo | null {
    const agent = this.get(id)
    if (!agent?.kind) return null
    return { ...RunInfo.bare(id, agent.state, this.isUnseen(id)), agent: agent.kind, title: agent.message ?? agent.label, cwd: agent.cwd }
  }

  /** The terminal on screen (null: none of these), and whether the window has the keyboard. */
  setViewing(id: string | null, focused: boolean): void {
    if (this.attention.setViewing(id, focused)) this.emit('change', id!)
  }

  // Which agent.

  private probeSoon(): void {
    if (this.timer || this.probing) return
    this.timer = setTimeout(() => void this.probe(), Math.min(PROBE_MS * (this.quiet + 1), PROBE_MAX_MS))
    this.timer.unref()
  }

  private async probe(): Promise<void> {
    this.timer = undefined
    this.probing = true
    const started = performance.now()
    const asked = [...this.terminals.values()].flatMap((one) => (one.session.pid() ? { one, pid: one.session.pid()! } : []))
    let news = false
    try {
      const found = await probe(asked.map(({ pid }) => pid))
      for (const { one, pid } of asked) {
        const now = found.get(pid) ?? null
        if (this.terminals.get(one.shell.id) !== one) continue
        one.seen_at = started - TABLE_MS
        const same = isDeepStrictEqual(now, one.foreground)
        if (same && !hasLeft(one)) continue
        news ||= !same
        one.foreground = now
        this.look(one)
      }
    } catch (e) {
      logWarn(`the programs in the terminals could not be read: ${reason(e)}`)
    }
    this.quiet = news ? 0 : this.quiet + 1
    this.probing = false
    if (this.terminals.size && this.last_output > started - PROBE_SURE_MS) this.probeSoon()
    else this.quiet = 0
  }

  // What it does.

  /** Read what is in a terminal now. */
  private look(one: Followed): void {
    const { id } = one.shell
    clearTimeout(one.again)
    const before = one.agent
    one.agent = this.observe(one)
    if (one.agent) this.attention.observe(id, one.agent.state)
    else if (before) this.attention.forget(id)
    if (!isDeepStrictEqual(before, one.agent)) this.emit('change', id)
    for (const notice of this.attention.takeNotices()) this.emit('notice', notice)
  }

  private observe(one: Followed): ShellAgent | null {
    const { session, shell, foreground } = one
    // A reporter that never said goodbye.
    if (hasLeft(one)) session.withReports((reports) => reports.shellReturned())
    const reports = session.reports()
    const report = reports.authority()
    const found = foreground?.kind === 'agent' ? foreground.value : null
    const label = report?.agent ?? found?.agent
    if (label !== one.agent?.label) session.setManifest(label ? forLabel(label) : null)
    if (!label) return null

    const [activity, shown] = session.reading()
    if (activity === 'working' && !shown) {
      one.again = setTimeout(() => this.look(one), Math.max(OUTPUT_SPEAKS_MS - (session.quietFor() ?? 0), READ_MS))
      one.again.unref()
    }
    return {
      label,
      kind: kindOf(label),
      state: STATES[activity],
      process: found?.process ?? null,
      pid: found?.pid ?? null,
      hinted: found?.hinted ?? false,
      reporter: report?.source ?? null,
      message: report?.message ?? null,
      session_id: reports.sessionId(),
      cwd: shell.entry.cwd
    }
  }
}
