/** Reads one JSON value; a missing or wrong one reads as the empty value of its type. */
export type Read<T> = (raw: unknown) => T

export const str: Read<string> = (raw) => (typeof raw === 'string' ? raw : '')
export const num: Read<number> = (raw) => (typeof raw === 'number' ? raw : 0)
export const bool: Read<boolean> = (raw) => raw === true

export const list = <T>(item: Read<T>): Read<T[]> => (raw) => (Array.isArray(raw) ? raw.map(item) : [])

const camel = (name: string): string => name.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase())

/** An object whose snake_case fields come from GitHub's camelCase ones. */
export function shape<S extends Record<string, Read<unknown>>>(fields: S): Read<{ [K in keyof S]: ReturnType<S[K]> }> {
  const readers = Object.entries(fields).map(([name, read]) => ({ name, key: camel(name), read }))
  return (raw) => {
    const from = (raw ?? {}) as Record<string, unknown>
    return Object.fromEntries(readers.map(({ name, key, read }) => [name, read(from[key])])) as { [K in keyof S]: ReturnType<S[K]> }
  }
}

/** The value at `path` (`repository.pullRequest.id`) inside a JSON value. */
export function at(raw: unknown, path: string): unknown {
  let value = raw
  for (const key of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

export const strAt = (raw: unknown, path: string): string => str(at(raw, path))
export const numAt = (raw: unknown, path: string): number => num(at(raw, path))
export const boolAt = (raw: unknown, path: string): boolean => bool(at(raw, path))
export const listAt = (raw: unknown, path: string): unknown[] => list((item) => item)(at(raw, path))
