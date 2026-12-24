import type { ChatOp, Signal } from '../session'
import { Places, slashItems } from '../session/composer'
import { oneLine, plainLine } from '../session/types'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import type { Exits } from './exits'
import type { LinkReader } from './link_reader'
import { since, type AgentProcess, type Run } from './run'
import type { ScreenReader } from './screen'
import type { Sessions } from './sessions'
import type { Signals } from './signals'

/** The most that is shown of what an agent does. */
const LINE_CHARS = 200
/** While a screen keeps changing it is read this often. */
const LOOK_EVERY_MS = 150

/** Follows the agent of a run: its records, its screen and its end move the run; nothing asks them in a loop. */
export class Follower {
  constructor(
    private readonly sessions: Sessions,
    private readonly signals: Signals,
    private readonly screen: ScreenReader,
    private readonly links: LinkReader,
    private readonly exits: Exits
  ) {}

  attach(run: Run, proc: AgentProcess): void {
    const { program, link, term, reader } = proc
    if (!program) return
    void learnCommands(run)
    const deliver = (ops: ChatOp[], signals: Signal[]): void => this.heard(run, proc, ops, signals)
    if (link) {
      proc.cleanup.push(link.on('change', () => this.lookIn(run, proc, 0)), () => link.stop())
      link.start(deliver)
    } else if (term) {
      reader?.start(deliver)
      proc.cleanup.push(term.on('change', () => this.lookIn(run, proc, LOOK_EVERY_MS - since(proc.looked))))
    }
    // Also heard for a process that no longer is the run's: the next one waits for its end.
    program.on('exit', () => void this.exits.ended(run, proc))
    if (proc.alive) this.look(run, proc)
    else void this.exits.ended(run, proc)
  }

  /** Something the state of `run` depends on changed. */
  wake(run: Run): void {
    this.lookIn(run, run.proc, 0)
  }

  private heard(run: Run, proc: AgentProcess, ops: ChatOp[], signals: Signal[]): void {
    if (run.proc !== proc) return
    proc.heard_at = performance.now()
    if (ops.some((op) => op.kind === 'upsert' && op.item.type === 'tool_call')) proc.first_call ??= Date.now()
    run.chat.apply(ops)
    const [before] = run.source
    if (proc.reader) run.source = proc.reader.position()
    else if (proc.link?.record) run.source = [proc.link.record, 0]
    if (run.source[0] !== before) this.sessions.claim(run, before)
    if (proc.link) this.describe(run, ops)
    this.sessions.save(run, true)
    for (const signal of signals) this.signals.take(run, signal)
    this.wake(run)
  }

  /** What a connected agent does, in a line: a terminal shows that itself. */
  private describe(run: Run, ops: readonly ChatOp[]): void {
    const last = ops.findLast((op) => op.kind === 'upsert' && (op.item.type === 'tool_call' || op.item.type === 'agent_text'))
    if (last?.kind !== 'upsert') return
    const { item } = last
    const text = item.type === 'tool_call' ? `${item.name} ${item.input}` : item.type === 'agent_text' ? (item.text.split('\n').map(plainLine).findLast(Boolean) ?? '') : ''
    const line = oneLine(text, LINE_CHARS)
    if (!line || line === run.info.last_line) return
    run.info.last_line = line
    this.sessions.show(run)
  }

  private look(run: Run, proc: AgentProcess): void {
    clearTimeout(proc.timer)
    proc.timer = undefined
    if (run.proc !== proc || this.sessions.closed) return
    proc.looked = performance.now()
    const again = (proc.link ? this.links : this.screen).look(run)
    if (Number.isFinite(again)) this.lookIn(run, proc, again)
  }

  private lookIn(run: Run, proc: AgentProcess, ms: number): void {
    // Timers may fire a moment early.
    const wait = Math.max(0, Math.ceil(ms))
    const at = performance.now() + wait
    if (proc.timer && proc.look_at <= at) return
    clearTimeout(proc.timer)
    proc.look_at = at
    proc.timer = setTimeout(() => this.look(run, proc), wait)
  }
}

async function learnCommands(run: Run): Promise<void> {
  try {
    const { info, offered } = run
    const items = await slashItems(info.agent, Places.user(info.cwd), info.connected ? { told: offered } : null)
    run.commands = new Set(items.filter((item) => item.insert.startsWith('/')).map((item) => item.name))
  } catch (e) {
    logWarn(`commands of ${run.info.agent}: ${reason(e)}`)
  }
}
