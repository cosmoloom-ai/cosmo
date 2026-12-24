/**
 * Reading fields of JSON that people and other versions write. With a fallback, a missing value or one of another type
 * gives the fallback; without one the field is required and anything else throws, which makes the whole file count as
 * damaged (it is then kept aside, never overwritten).
 */
export type Fields = Record<string, unknown>

/** `raw` as an object; missing is an empty one, anything else throws. */
export function fields(raw: unknown): Fields {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`expected an object, found ${kind(raw)}`)
  return raw as Fields
}

export function str(v: unknown, fallback?: string): string {
  return typeof v === 'string' ? v : need(fallback, 'a string', v)
}

export function num(v: unknown, fallback?: number): number {
  return typeof v === 'number' ? v : need(fallback, 'a number', v)
}

export function bool(v: unknown, fallback?: boolean): boolean {
  return typeof v === 'boolean' ? v : need(fallback, 'true or false', v)
}

/** One of `values`; a value of a newer version reads as the fallback. */
export function oneOf<T extends string>(v: unknown, values: readonly T[], fallback?: T): T {
  return values.includes(v as T) ? (v as T) : need(fallback, `one of ${values.join(', ')}`, v)
}

/** Missing or of another type: null. */
export const optStr = (v: unknown): string | null => (typeof v === 'string' ? v : null)
export const optNum = (v: unknown): number | null => (typeof v === 'number' ? v : null)

/** The strings of a list; missing is an empty one. */
export const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])

/** A list read with `from`; missing is an empty one, anything but a list throws. Also `readJson(file, listOf(Task.from))`. */
export function list<T>(v: unknown, from: (raw: unknown) => T): T[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) throw new Error(`expected a list, found ${kind(v)}`)
  return v.map((x) => from(x))
}

export const listOf = <T>(from: (raw: unknown) => T) => (raw: unknown): T[] => list(raw, from)

/** An object as a map, its values read with `from`. */
export function mapOf<T>(from: (raw: unknown) => T): (raw: unknown) => Map<string, T> {
  return (raw) => new Map(Object.entries(fields(raw)).map(([k, v]) => [k, from(v)]))
}

function need<T>(fallback: T | undefined, what: string, found: unknown): T {
  if (fallback === undefined) throw new Error(`expected ${what}, found ${kind(found)}`)
  return fallback
}

const kind = (v: unknown): string => (v === undefined ? 'nothing' : v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : JSON.stringify(v))

/** A number of things: whole, and not below zero. */
export const count = (raw: unknown): number => Math.max(0, Math.round(num(raw, 0)))
