/** When each task of a plan can begin and must have begun, from how long they take and what comes after what. */

import type { Diagram } from './model'

export interface Time {
  start: number
  end: number
  latestStart: number
  latestEnd: number
  /** How long it can wait; 0 on the critical path. */
  slack: number
}

/** By task. Those behind one that nobody has estimated are left out. */
export function scheduleOf(d: Diagram): Map<string, Time> {
  const lengths = new Map(d.nodes.flatMap((n) => (n.type === 'milestone' ? [[n.id, n.data.duration ?? 0] as const] : n.data.duration == null ? [] : [[n.id, n.data.duration] as const])))
  const before = Map.groupBy(d.edges, (e) => e.target)
  const after = Map.groupBy(d.edges, (e) => e.source)
  const ends = new Map<string, number | null>()
  /** The earliest end; null behind a circle or something not known. */
  const endOf = (id: string): number | null => {
    const found = ends.get(id)
    if (found !== undefined) return found
    ends.set(id, null)
    const length = lengths.get(id)
    const earlier = (before.get(id) ?? []).map((e) => endOf(e.source))
    const end = length === undefined || earlier.includes(null) ? null : Math.max(0, ...(earlier as number[])) + length
    ends.set(id, end)
    return end
  }
  for (const n of d.nodes) endOf(n.id)
  const all = Math.max(0, ...[...ends.values()].map((end) => end ?? 0))
  const starts = new Map<string, number>()
  const latest = (id: string): number => {
    const found = starts.get(id)
    if (found !== undefined) return found
    starts.set(id, all)
    const later = (after.get(id) ?? []).filter((e) => ends.get(e.target) != null).map((e) => latest(e.target))
    const start = Math.min(all, ...later) - lengths.get(id)!
    starts.set(id, start)
    return start
  }
  return new Map([...ends].flatMap(([id, end]) => {
    if (end === null) return []
    const length = lengths.get(id)!
    const latestStart = latest(id)
    return [[id, { start: end - length, end, latestStart, latestEnd: latestStart + length, slack: Math.round((latestStart - end + length) * 1e6) / 1e6 }] as const]
  }))
}
