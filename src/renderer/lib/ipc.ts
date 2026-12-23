import { useCallback, useRef, useSyncExternalStore } from 'react'
import type { AppFeatures } from '../../main/features'
import type { Bridge } from '../../preload/window'
import type { CallError, CallsOf, LiveRef, LivesOf, LiveUpdate } from '../../shared/ipc'
import { reuse } from './reuse'

declare global {
  interface Window {
    cosmo: Bridge
  }
}

/** An error of the main process, with the kind it was thrown with. */
export class RemoteError extends Error {
  readonly kind: string | null
  readonly data: unknown
  constructor({ message, kind, data }: CallError) {
    super(message)
    this.kind = kind
    this.data = data
  }
}

/** `names.a.b` as the string `a.b`, made once. */
function table<T>(leaf: (name: string) => unknown): T {
  const nested = (make: (key: string) => unknown): unknown => {
    const made = new Map<string, unknown>()
    return new Proxy({}, {
      get: (_, key) => {
        if (typeof key !== 'string') return undefined
        if (!made.has(key)) made.set(key, make(key))
        return made.get(key)
      }
    })
  }
  return nested((feature) => nested((name) => leaf(`${feature}.${name}`))) as T
}

/** The main process's calls: `await api.git.log(root)`. */
export const api = table<CallsOf<AppFeatures>>((name) => async (...args: unknown[]) => {
  const result = await window.cosmo.call(name, args)
  if ('error' in result) throw new RemoteError(result.error)
  return result.ok
})

/** The main process's live values: `useLive(live.git.status, root)`. */
export const live = table<LivesOf<AppFeatures>>((name): LiveRef<unknown, unknown> => ({ name }))

/** Follows a live value without React (a terminal, a chat's stream). */
export function follow<K, T, P>(ref: LiveRef<K, T, P>, key: K, onUpdate: (update: LiveUpdate<T, P>) => void): () => void {
  return window.cosmo.open(ref.name, key, onUpdate as (update: LiveUpdate<unknown, unknown>) => void)
}

export interface LiveState<T> {
  /** The last value; `undefined` until the first one is there. */
  value: T | undefined
  error: RemoteError | null
}
interface Entry {
  state: LiveState<unknown>
  readers: Set<() => void>
  stop: () => void
  closing: number | null
}
const entries = new Map<string, Entry>()
const EMPTY: LiveState<never> = { value: undefined, error: null }
/** A value stays open this long after its last reader left: going back to a page shows it at once. */
const LINGER_MS = 5000

function start<K, T>(ref: LiveRef<K, T>, key: K, id: string): Entry {
  const entry: Entry = { state: EMPTY, readers: new Set(), stop: () => {}, closing: null }
  entry.stop = follow(ref, key, (update) => {
    if ('error' in update) entry.state = { value: entry.state.value, error: new RemoteError(update.error) }
    else if ('set' in update) {
      // Parts that did not change keep their identity, so only what moved is drawn again.
      const value = reuse(entry.state.value, update.set)
      if (value === entry.state.value && !entry.state.error) return
      entry.state = { value, error: null }
    }
    for (const read of entry.readers) read()
  })
  entries.set(id, entry)
  return entry
}

const idOf = <K, T>(ref: LiveRef<K, T>, key: K): string => `${ref.name} ${JSON.stringify(key)}`

/** Adds a reader to a live value, which starts with the first one and goes on a while after the last. */
function join<K, T>(ref: LiveRef<K, T>, key: K, read: () => void): () => void {
  const id = idOf(ref, key)
  const entry = entries.get(id) ?? start(ref, key, id)
  if (entry.closing !== null) window.clearTimeout(entry.closing)
  entry.closing = null
  entry.readers.add(read)
  return () => {
    entry.readers.delete(read)
    if (entry.readers.size) return
    entry.closing = window.setTimeout(() => {
      entries.delete(id)
      entry.stop()
    }, LINGER_MS)
  }
}

/** Follows a live value while the component is on screen; `null` as the key follows nothing. All readers of one key share it. */
export function useLiveState<K, T>(ref: LiveRef<K, T>, key: K | null): LiveState<T> {
  const id = key === null ? null : idOf(ref, key)
  // `id` stands for the key's content.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const subscribe = useCallback((read: () => void) => (id === null ? () => {} : join(ref, key as K, read)), [ref, id])
  return useSyncExternalStore(subscribe, () => (id === null ? EMPTY : (entries.get(id)?.state ?? EMPTY)) as LiveState<T>)
}

/** Follows one live value for several keys, each as soon as it is there. */
export function useLives<K, T>(ref: LiveRef<K, T>, keys: readonly K[]): readonly LiveState<T>[] {
  const ids = keys.map((key) => idOf(ref, key))
  const all = ids.join('\n')
  const last = useRef<readonly LiveState<T>[]>([])
  const subscribe = useCallback((read: () => void) => {
    const stops = keys.map((key) => join(ref, key, read))
    return () => stops.forEach((stop) => stop())
    // `all` stands for the keys' content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, all])
  return useSyncExternalStore(subscribe, () => {
    const now = ids.map((id) => (entries.get(id)?.state ?? EMPTY) as LiveState<T>)
    if (now.length !== last.current.length || now.some((state, i) => state !== last.current[i])) last.current = now
    return last.current
  })
}

export const useLive = <K, T>(ref: LiveRef<K, T>, key: K | null): T | undefined => useLiveState(ref, key).value
