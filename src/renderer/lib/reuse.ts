const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype

/** `next`, with every part that equals the same part of `last` replaced by it: `===` then tells what changed. */
export function reuse<T>(last: unknown, next: T): T {
  if (Object.is(last, next)) return next
  if (Array.isArray(last) && Array.isArray(next)) {
    let same = last.length === next.length
    const out = next.map((item, i) => {
      const kept = reuse(last[i], item)
      if (kept !== last[i]) same = false
      return kept
    })
    return (same ? last : out) as T
  }
  if (isPlain(last) && isPlain(next)) {
    const keys = Object.keys(next)
    let same = keys.length === Object.keys(last).length
    const out: Record<string, unknown> = {}
    for (const key of keys) {
      out[key] = reuse(last[key], next[key])
      if (out[key] !== last[key] || !(key in last)) same = false
    }
    return (same ? last : out) as T
  }
  return next
}
