import { logWarn } from '../store/log'

type Listener<T> = (event: T) => void

/** Typed events: `class Foo extends Emitter<{ change: string; closed: void }>`. */
export class Emitter<Events extends object> {
  private listeners = new Map<keyof Events, Set<Listener<never>>>()

  /** Call `listener` on every `name`; returns how to stop. */
  on<K extends keyof Events>(name: K, listener: Listener<Events[K]>): () => void {
    let set = this.listeners.get(name)
    if (!set) this.listeners.set(name, (set = new Set()))
    set.add(listener as Listener<never>)
    return () => void set.delete(listener as Listener<never>)
  }

  /** Call `listener` on the next `name` only. */
  once<K extends keyof Events>(name: K, listener: Listener<Events[K]>): () => void {
    const off = this.on(name, (event) => {
      off()
      listener(event)
    })
    return off
  }

  /** Tell every listener, in the order they came. One that throws is logged and does not stop the others. */
  emit<K extends keyof Events>(name: K, ...[event]: Events[K] extends void ? [] : [Events[K]]): void {
    for (const listener of [...(this.listeners.get(name) ?? [])]) {
      try {
        ;(listener as Listener<unknown>)(event)
      } catch (e) {
        logWarn(`a listener of "${String(name)}" failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
      }
    }
  }

  removeAllListeners(): void {
    this.listeners.clear()
  }
}
