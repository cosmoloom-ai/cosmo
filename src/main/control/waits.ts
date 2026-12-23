import { MethodError } from '../../core/control'
import { paneSession } from '../../core/panes'
import { coalesce } from '../../core/util/timing'
import type { TerminalKey } from '../../shared/terminals'
import type { App } from '../app'

/** No wait is longer, also one nobody gave a limit. */
export const LONGEST_MS = 3_600_000
/** A terminal that prints without end is read this often. */
const READ_MS = 60

export interface Limits {
  /** Null: `LONGEST_MS`. */
  ms: number | null
  /** The client left: nobody waits for the answer. */
  gone: AbortSignal
  /** What `timeout` says. */
  late: string
}

/** The first thing `look` finds, now or when `follow` says that something changed. */
export function until<T>(look: () => T | null, follow: (changed: () => void) => () => void, { ms, gone, late }: Limits): Promise<T> {
  return new Promise((resolve, reject) => {
    const stops: (() => void)[] = []
    let over = false
    const end = (settle: () => void): void => {
      if (over) return
      over = true
      for (const stop of stops) stop()
      settle()
    }
    const check = (): void => {
      if (over) return
      try {
        const found = look()
        if (found !== null) end(() => resolve(found))
      } catch (e) {
        end(() => reject(e as Error))
      }
    }
    check()
    if (over) return
    const timer = setTimeout(() => end(() => reject(new MethodError('timeout', late))), Math.min(ms ?? LONGEST_MS, LONGEST_MS))
    const left = (): void => end(() => reject(new MethodError('timeout', 'nobody waits any more')))
    gone.addEventListener('abort', left)
    stops.push(() => clearTimeout(timer), () => gone.removeEventListener('abort', left), follow(check))
    // Between the first look and now.
    check()
    if (over) for (const stop of stops) stop()
  })
}

/** Calls `changed` when a terminal printed something, also when it gets another shell, and when it is gone. */
export function followOutput({ terminals, sessions }: App, { root, id }: TerminalKey, changed: () => void): () => void {
  const run = paneSession(id)
  const soon = coalesce(changed, 0, READ_MS)
  let seen = terminals.session({ root, id })
  let off = seen?.on('change', soon) ?? (() => {})
  const attach = (at: TerminalKey): void => {
    if (at.root !== root || at.id !== (run ?? id)) return
    const now = run !== null || terminals.of(root).get(id) ? terminals.session({ root, id }) : null
    if (now !== seen) {
      off()
      seen = now
      off = now?.on('change', soon) ?? (() => {})
    }
    soon()
  }
  const stops = run === null ? [terminals.on('shell', attach), terminals.on('closed', attach)] : [sessions.on('run', attach)]
  return () => {
    off()
    soon.cancel()
    for (const stop of stops) stop()
  }
}
