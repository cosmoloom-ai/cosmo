import { logWarn } from '../store/log'

/** Longest time the terminals take of one turn of the event loop. */
const BUDGET_MS = 5

/** Something with work to do in small steps: a terminal with output to read. */
export interface Work {
  /** Do a step of about a millisecond. Returns whether more is left. */
  step(): boolean
}

const pending = new Set<Work>()
let scheduled = false

/** Have `work` done soon, sharing the time with all other terminals. A terminal without output costs nothing. */
export function schedule(work: Work): void {
  pending.add(work)
  if (scheduled) return
  scheduled = true
  setImmediate(run)
}

/** Its turn is over: it was closed. */
export function unschedule(work: Work): void {
  pending.delete(work)
}

/** One that fails does not stop the others. */
function stepped(work: Work): boolean {
  try {
    return work.step()
  } catch (e) {
    logWarn(`a terminal failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    return false
  }
}

function run(): void {
  scheduled = false
  const end = performance.now() + BUDGET_MS
  do {
    // One step each, in turn, so that a busy terminal does not hold up the others.
    for (const work of [...pending]) {
      if (!pending.delete(work)) continue
      if (stepped(work)) pending.add(work)
      if (performance.now() >= end) break
    }
  } while (pending.size && performance.now() < end)
  if (pending.size && !scheduled) {
    scheduled = true
    setImmediate(run)
  }
}
