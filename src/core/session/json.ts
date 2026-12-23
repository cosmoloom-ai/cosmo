/**
 * A parsed value whose shape another program decides. Reach into it with `?.` (a missing step gives undefined) and read
 * the ends with `text`, `number` and `items`, which never fail.
 */
export interface Json {
  readonly [key: string]: Json | undefined
}

/** The object a line holds, or null when it is not JSON (a line cut in the middle) or not an object. */
export function parse(line: string): Json | null {
  try {
    const value: unknown = JSON.parse(line)
    return typeof value === 'object' && value !== null ? (value as Json) : null
  } catch {
    return null
  }
}

/** A string, or '' for anything else. */
export const text = (v: unknown): string => (typeof v === 'string' ? v : '')

/** A string with something in it, or null. */
export const filled = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)

export const number = (v: unknown): number => (typeof v === 'number' ? v : 0)

export const items = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : [])

/** The first of `keys` that holds a string with something in it. */
export function firstText(v: Json | null | undefined, keys: readonly string[]): string | null {
  for (const key of keys) {
    const found = filled(v?.[key])
    if (found !== null) return found
  }
  return null
}

/** Unix seconds of an RFC 3339 time, or null. */
export function seconds(v: unknown): number | null {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
}
