/** Looking into a parsed contract, where anything may be missing or of another kind than it should be. */

type Obj = Record<string, unknown>

const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export const get = (v: unknown, key: string): unknown => (isObject(v) && Object.hasOwn(v, key) ? v[key] : undefined)
export const entries = (v: unknown): [string, unknown][] => (isObject(v) ? Object.entries(v) : [])
export const items = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** A value as it is written. */
export const scalar = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))

/** The text of a field, empty when it has none. */
export function text(v: unknown, key: string): string {
  const s = scalar(get(v, key)).trim()
  return s === 'null' ? '' : s
}

export const yes = (v: unknown): boolean => v === true || v === 'true'

/** The texts of a list, or of a single value. */
export const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : items(v).map(scalar)).filter(Boolean)

/** The last part of a `$ref`. */
export function refName(v: unknown): string {
  const ref = get(v, '$ref')
  return typeof ref === 'string' ? decode(ref.slice(ref.lastIndexOf('/') + 1)) : ''
}

/** Follows references inside the document (`#/components/schemas/Order`). */
export function deref(root: unknown, v: unknown): unknown {
  for (let hops = 0; hops < 16; hops++) {
    const ref = get(v, '$ref')
    if (typeof ref !== 'string' || !ref.startsWith('#/')) return v
    const target = ref.slice(2).split('/').reduce((at: unknown, part) => (Array.isArray(at) ? at[+part] : get(at, decode(part))), root)
    if (target === undefined) return v
    v = target
  }
  return v
}

function decode(part: string): string {
  const plain = part.replaceAll('~1', '/').replaceAll('~0', '~')
  try {
    return decodeURIComponent(plain)
  } catch {
    return plain
  }
}
