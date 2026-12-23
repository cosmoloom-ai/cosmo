import os from 'node:os'
import { computerMemory, processTable, type ProcessTable } from './process_table'

/** Processor and memory use of sessions, of the app and of the computer. */

export interface Usage {
  /** Percent of one core, summed over the processes. */
  cpu: number
  /** Resident bytes. */
  memory: number
  /** Processes counted. */
  processes: number
}

export const Usage = {
  none: (): Usage => ({ cpu: 0, memory: 0, processes: 0 }),
  sum: (all: readonly Usage[]): Usage =>
    all.reduce((sum, u) => ({ cpu: sum.cpu + u.cpu, memory: sum.memory + u.memory, processes: sum.processes + u.processes }), Usage.none())
}

/**
 * Samples while somebody looks: call `refresh` now and then, and ask in between. Processor use is what was used between the
 * last two samples, so after the first one it is 0.
 */
export class Sampler {
  private before: ProcessTable | null = null
  private now: ProcessTable | null = null
  private computer: [used: number, total: number] = [0, 0]
  private busy = 0
  private times = coreTimes()

  async refresh(): Promise<void> {
    const [table, memory] = await Promise.all([processTable(), computerMemory()])
    this.computer = memory
    const times = coreTimes()
    if (times.all > this.times.all) this.busy = (times.busy - this.times.busy) / (times.all - this.times.all)
    this.times = times
    if (table === this.now) return
    this.before = this.now
    this.now = table
  }

  /** `pid` with all it started; nothing when it has ended. `without`: processes that are counted elsewhere. */
  usage(pid: number, without: ReadonlySet<number> = new Set()): Usage {
    const { now } = this
    const processes = (now?.tree(pid) ?? []).flatMap((id) => (without.has(id) ? [] : (now!.get(id) ?? [])))
    return Usage.sum(processes.map((p) => ({ cpu: this.cpu(p.pid), memory: p.memory, processes: 1 })))
  }

  /** The app and all it started. */
  app = (): Usage => this.usage(process.pid)

  /** Of what `pid` started, the process that takes most memory; null when that is `pid` itself. */
  heaviest(pid: number): string | null {
    const all = (this.now?.tree(pid) ?? []).flatMap((id) => this.now!.get(id) ?? [])
    const [first] = all.toSorted((a, b) => b.memory - a.memory)
    return first && first.pid !== pid ? first.name : null
  }

  /** `pid` and all it started, by id. */
  tree = (pid: number): number[] => (this.now?.get(pid) ? this.now.tree(pid) : [])

  /** Who started a process; null when it has ended. */
  parent = (pid: number): number | null => this.now?.get(pid)?.ppid ?? null

  /** How much of all its processors the computer used between the last two samples: 0 to 1. */
  load = (): number => this.busy

  /** The computer's memory. */
  memory = (): [used: number, total: number] => this.computer

  /** A process's name; empty when it has ended. */
  name = (pid: number): string => this.now?.get(pid)?.name ?? ''

  private cpu(pid: number): number {
    const { before, now } = this
    if (!before || !now) return 0
    const [then, at] = [before.get(pid), now.get(pid)!]
    // Another process may have got the id meanwhile: it used its time since it started.
    const used = at.cpu - (then && then.started === at.started ? then.cpu : 0)
    return (Math.max(0, used) / (now.at - before.at)) * 100
  }
}

function coreTimes(): { busy: number; all: number } {
  const times = os.cpus().map((core) => core.times)
  const all = times.reduce((sum, { user, nice, sys, idle, irq }) => sum + user + nice + sys + idle + irq, 0)
  return { all, busy: all - times.reduce((sum, { idle }) => sum + idle, 0) }
}
