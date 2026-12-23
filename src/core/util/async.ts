/** Resolves after `ms`. With a signal, at once when it aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done)
  })
}

const cell = new Int32Array(new SharedArrayBuffer(4))

/** Stop this thread for `ms`: only for the few milliseconds a file lock takes. */
export function sleepSync(ms: number): void {
  Atomics.wait(cell, 0, 0, ms)
}

export type Limiter = <T>(task: () => Promise<T>) => Promise<T>

/** Runs at most `max` tasks at once, the others in the order they came. `limiter(1)` is a queue. */
export function limiter(max: number): Limiter {
  let running = 0
  const waiting: (() => void)[] = []
  return async (task) => {
    if (running >= max) await new Promise<void>((go) => waiting.push(go))
    else running++
    try {
      return await task()
    } finally {
      // The place goes straight to the next one waiting.
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}

/** Tasks that may run side by side, and those that need to be alone; each in the order it came. */
export class Turns {
  private readonly waiting: { alone: boolean; go: () => void }[] = []
  /** How many run; -1: one that is alone. */
  private running = 0

  async run<T>(alone: boolean, task: () => Promise<T>): Promise<T> {
    await new Promise<void>((go) => {
      this.waiting.push({ alone, go })
      this.next()
    })
    try {
      return await task()
    } finally {
      this.running = alone ? 0 : this.running - 1
      this.next()
    }
  }

  private next(): void {
    for (let first = this.waiting[0]; first && (first.alone ? this.running === 0 : this.running >= 0); first = this.waiting[0]) {
      this.waiting.shift()
      this.running = first.alone ? -1 : this.running + 1
      first.go()
    }
  }
}

/** `fn` over `items`, at most `max` at once; results in the order of `items`. */
export async function mapLimit<T, R>(items: readonly T[], max: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(max, items.length) }, worker))
  return out
}

interface Call {
  started: boolean
  result: Promise<unknown>
}

/**
 * Shares one answer between callers that ask the same thing at the same time, without ever giving an old one: a call
 * that has not started yet is shared; while one runs, the callers after it share a single new call that starts when it
 * ends. So a burst of refreshes costs at most two runs, and everyone gets what was true after they asked.
 */
export class SharedCalls {
  private calls = new Map<string, Call>()

  run<T>(key: string, start: () => Promise<T>, limit: Limiter = (task) => task()): Promise<T> {
    const last = this.calls.get(key)
    if (last && !last.started) return last.result as Promise<T>
    const call: Call = { started: false, result: Promise.resolve() }
    const begin = (): Promise<T> => {
      call.started = true
      return start()
    }
    const turn = last ? last.result.then(noop, noop) : Promise.resolve()
    const result = turn.then(() => limit(begin)).finally(() => {
      if (this.calls.get(key) === call) this.calls.delete(key)
    })
    call.result = result
    this.calls.set(key, call)
    return result
  }
}

function noop(): void {}
