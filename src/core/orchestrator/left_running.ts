import { listeners } from '../ports'
import { commandLines, processTable, type ProcessTable } from '../process_table'
import { logWarn } from '../store'
import { reason } from '../util/paths'
import { workOf } from './background'
import { since, type AgentProcess, type Run } from './run'
import type { Sessions } from './sessions'

/** While an answer waits for a command, it is looked at this often. */
const LOOK_MS = 2000
/** An agent that hears by itself that a command ended begins a turn for that within this. */
const GOES_ON_WITHIN_MS = 15_000
/** An agent on another machine, or one that lets go of what it runs: no process of its commands can be seen, so nobody knows whether they end. */
const UNSEEN_MS = 5000
/** No answer waits longer for a command. */
const AT_MOST_MS = 10 * 60_000
/** Such a program ends only when it is stopped. */
const WATCHES = /\s--watch(?:All)?(?:=true)?(?=\s|$)/

/** The commands that `run` left running. One that ended counts until its agent had the time to go on for that. */
export const leftRunning = ({ leftRunning: left, proc }: Run): string[] => left.filter(({ pid }) => pid === null || !isDealtWith(proc, pid)).map(({ title }) => title)

function isDealtWith({ gone, turn_at }: AgentProcess, pid: number): boolean {
  const at = gone.get(pid)
  return at !== undefined && ((turn_at !== null && turn_at > at) || since(at) > GOES_ON_WITHIN_MS)
}

/**
 * What the answer of `run` waits for: an agent that leaves a build or its tests running and ends its turn has not said yet how they went.
 * It goes on when they are done.
 */
export const heldBy = (run: Run): string[] => (run.owes && !run.proc.lets_go ? leftRunning(run) : [])

/** Looks at the commands that answers wait for. Servers and the like never end: nobody waits for them. */
export class LeftRunning {
  private looking = false
  private looked = -Infinity

  constructor(private readonly sessions: Sessions) {}

  apply(): void {
    if (this.looking || since(this.looked) < LOOK_MS) return
    const held = [...this.sessions.live()].filter((run) => run.info.state === 'waiting_on_agent' && heldBy(run).length > 0)
    if (held.length > 0) void this.look(held)
  }

  private async look(runs: readonly Run[]): Promise<void> {
    this.looking = true
    try {
      const procs = runs.map((run) => run.proc)
      const [table, sockets] = await Promise.all([processTable(0), listeners()])
      const serving = new Set(sockets.map(({ pid }) => pid))
      const roots = runs.map((run) => rootsOf(table, run))
      const trees = roots.map((pids) => pids.map((pid) => table.tree(pid)))
      const lines = await commandLines(trees.flat(2))
      runs.forEach((run, i) => {
        if (run.proc !== procs[i]) return
        for (const { pid } of run.leftRunning) if (pid !== null && !table.get(pid) && !run.proc.gone.has(pid)) run.proc.gone.set(pid, performance.now())
        const isEndless = (tree: number[]): boolean => tree.some((pid) => serving.has(pid) || WATCHES.test(lines.get(pid) ?? ''))
        const waited = since(run.proc.state_since)
        const isUnseen = trees[i]!.length === 0 && run.proc.gone.size === 0 && waited > UNSEEN_MS
        run.proc.lets_go ||= isUnseen || (trees[i]!.length > 0 && trees[i]!.every(isEndless)) || waited > AT_MOST_MS
        this.sessions.wake(run)
      })
    } catch (e) {
      logWarn(`commands left running: ${reason(e)}`)
    } finally {
      this.looking = false
      this.looked = performance.now()
    }
  }
}

/** The processes of those commands: the ones the agent names, else all that it left running. */
function rootsOf(table: ProcessTable, { leftRunning: left, proc }: Run): number[] {
  const named = left.flatMap(({ pid }) => pid ?? [])
  return named.length > 0 ? named.filter((pid) => table.get(pid)) : workOf(table, proc).map(({ pid }) => pid)
}
