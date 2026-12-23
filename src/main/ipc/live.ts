import type { CallError, Live, LiveUpdate } from '../../shared/ipc'
import { why } from '../text'

export function toCallError(error: unknown): CallError {
  if (!(error instanceof Error)) return { message: String(error), kind: null, data: null }
  const { kind = null, data = null } = error as Error & { kind?: string; data?: unknown }
  return { message: why(error), kind, data }
}

/** Changes that arrive within one frame are answered once. */
const FRAME_MS = 16

/**
 * A live value that is read again whenever it may have changed. `watch` starts listening for the key and returns how to stop;
 * it calls `changed` as often as it likes. One read runs at a time, and a change during a read leads to one more.
 */
export function snapshot<K, T>(read: (key: K) => T | Promise<T>, watch: (key: K, changed: () => void) => () => void): Live<K, T> {
  return {
    open(key, send) {
      let closed = false
      let reading = false
      let stale = false
      let timer: NodeJS.Timeout | null = null

      const refresh = async (): Promise<void> => {
        timer = null
        if (reading) {
          stale = true
          return
        }
        reading = true
        do {
          stale = false
          let update: LiveUpdate<T>
          try {
            update = { set: await read(key) }
          } catch (error) {
            update = { error: toCallError(error) }
          }
          if (closed) return
          if (!stale) send(update)
        } while (stale)
        reading = false
      }
      const stop = watch(key, () => {
        timer ??= setTimeout(refresh, FRAME_MS)
      })
      void refresh()
      return () => {
        closed = true
        if (timer) clearTimeout(timer)
        stop()
      }
    }
  }
}

/** A live value that sends its state once and then what changed: for long lists and terminals. */
export const stream = <K, T, P>(open: Live<K, T, P>['open']): Live<K, T, P> => ({ open })
