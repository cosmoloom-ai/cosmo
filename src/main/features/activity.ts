import * as activity from '../../core/activity'
import { type ActivityHead, type ActivityQuery, DEEDS, type Deed } from '../../shared/activity'
import type { App } from '../app'
import { stream } from '../ipc/live'
import { coalesce } from '../../core/util/timing'

/** Agents that work write all the time; the log follows once in so long. */
const EVERY_MS = 1000
/** Tools used within this of each other are one line. */
const FOLD_MS = 10 * 60_000
/** Lines sent at most. */
const MOST = 1500
/** Names in a line that stands for several files. */
const NAMES = 3

/**
 * Tools a session used one after the other, and files it changed, as one line each: the newest, with how many there were. Its failure
 * and why is one line too.
 */
export function fold(entries: readonly (activity.Entry & { root: string })[]): Deed[] {
  const out: Deed[] = []
  const last = new Map<string, { deed: Deed; from: number; names: Set<string> }>()
  for (const { ts, seq, root, run, title, agent, kind, text, from, state } of entries) {
    const key = `${root} ${run}`
    const before = last.get(key)
    const folds = kind === 'tool' || kind === 'edit'
    if (folds && before?.deed.kind === kind && before.from - ts < FOLD_MS && new Date(ts).getDate() === new Date(before.deed.ts).getDate()) {
      before.deed.count++
      before.from = ts
      if (kind === 'edit') {
        before.names.add(text)
        before.deed.text = [...before.names].slice(0, NAMES).join(', ') + (before.names.size > NAMES ? ` +${before.names.size - NAMES}` : '')
      }
      continue
    }
    if (kind === 'error' && before?.deed.kind === 'failed' && !before.deed.text) {
      before.deed.text = text
      continue
    }
    if (out.length >= MOST) break
    const deed: Deed = { root, seq, run, title, agent, kind, text, from, state, ts, count: 1 }
    out.push(deed)
    last.set(key, { deed, from: ts, names: new Set([text]) })
  }
  return out
}

/** What is new in `next`, and how many lines of `before` stay at its end. */
export function headOf(before: readonly string[], next: readonly string[]): number {
  let keep = 0
  while (keep < before.length && keep < next.length && before[before.length - 1 - keep] === next[next.length - 1 - keep]) keep++
  return keep
}

/** What the agents did, across every open workspace. */
export const activityFeature = (app: App) => ({
  live: {
    log: stream<ActivityQuery, ActivityHead, ActivityHead>(({ root, show }, send) => {
      let sent: string[] | null = null
      const tell = (): void => {
        const sources = app.sessions.all().filter((one) => root === null || one.root === root)
          .map(({ root: at, orchestrator }) => activity.collect(orchestrator.activitySources(), DEEDS[show]).map((entry) => ({ ...entry, root: at })))
        const deeds = fold(sources.length === 1 ? sources[0]! : sources.flat().sort((a, b) => b.ts - a.ts || b.seq - a.seq))
        const next = deeds.map((deed) => JSON.stringify(deed))
        const keep = sent ? headOf(sent, next) : 0
        if (sent && keep === next.length && keep === sent.length) return
        const head = deeds.slice(0, deeds.length - keep)
        send(sent ? { patch: { head, keep } } : { set: { head, keep: 0 } })
        sent = next
      }
      const update = coalesce(tell, 0, EVERY_MS)
      tell()
      const stops = [app.sessions.on('change', update), app.sessions.on('chat', update), app.workspaces.on('change', update)]
      return () => {
        update.cancel()
        stops.forEach((stop) => stop())
      }
    })
  }
})
