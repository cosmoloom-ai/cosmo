import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

/** A terminal with nothing to do for so long is put away. */
export const REST_AFTER_MS = 60_000
/** By then the terminals of one round are packed. */
const COLLECT_AFTER_MS = 5_000

const since = new Map<{ rest(): void }, number>()
let timer: NodeJS.Timeout | null = null

/** `terminal` did something: it may rest a while after the last time. One timer for all of them, none when nobody is due. */
export function restLater(terminal: { rest(): void }): void {
  since.set(terminal, performance.now())
  timer ??= wait(REST_AFTER_MS)
}

const wait = (ms: number): NodeJS.Timeout => setTimeout(look, ms).unref()

function look(): void {
  timer = null
  const now = performance.now()
  let next = Infinity
  let resting = false
  for (const [terminal, at] of since) {
    const left = at + REST_AFTER_MS - now
    // Timers may fire a moment early.
    if (left > 5) next = Math.min(next, left)
    else {
      since.delete(terminal)
      terminal.rest()
      resting = true
    }
  }
  if (since.size) timer = wait(next)
  if (resting) setTimeout(collect, COLLECT_AFTER_MS).unref()
}

type Collect = (how: { type: 'major'; execution: 'async' }) => void
let gc: Collect | null = null

/** V8 collects nothing while nothing happens: what was put away would keep its memory for hours. This takes a few milliseconds. */
function collect(): void {
  if (!gc) {
    setFlagsFromString('--expose-gc')
    gc = runInNewContext('gc') as Collect
    setFlagsFromString('--no-expose-gc')
  }
  gc({ type: 'major', execution: 'async' })
}
