import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemoteError } from '../../lib/ipc'

export interface Read<T> {
  value: T | null
  error: string | null
  /** Shows a change before it is read again. */
  change: (next: (value: T) => T) => void
}

/** Reads something once, and again when asked; an error keeps its kind. */
export function useReadAgain<T>(key: string, read: () => Promise<T>): { value: T | null; error: RemoteError | null; again: () => void } {
  const [n, setN] = useState(0)
  const [state, setState] = useState<{ key: string; value: T | null; error: RemoteError | null }>({ key, value: null, error: null })
  const latest = useRef(read)
  latest.current = read
  useEffect(() => {
    let gone = false
    latest.current().then((value) => !gone && setState({ key, value, error: null }), (error: RemoteError) => !gone && setState({ key, value: null, error }))
    return () => void (gone = true)
  }, [key, n])
  const again = useCallback(() => setN((now) => now + 1), [])
  return state.key === key ? { value: state.value, error: state.error, again } : { value: null, error: null, again }
}

/** Reads something once for each `key`; null reads nothing. What was asked before never shows under the next key. */
export function useRead<T>(key: string | null, read: () => Promise<T>): Read<T> {
  const [state, setState] = useState<{ key: string | null; value: T | null; error: string | null }>({ key: null, value: null, error: null })
  const latest = useRef(read)
  latest.current = read
  useEffect(() => {
    if (key === null) return
    let gone = false
    latest.current().then((value) => !gone && setState({ key, value, error: null }), (error: Error) => !gone && setState({ key, value: null, error: error.message }))
    return () => void (gone = true)
  }, [key])
  const change = useCallback((next: (value: T) => T) => setState((now) => (now.value === null ? now : { ...now, value: next(now.value) })), [])
  return state.key === key ? { value: state.value, error: state.error, change } : { value: null, error: null, change }
}
