export interface Coalesced {
  /** Ask for a run. */
  (): void
  /** Run now if one is due. */
  flush(): void
  /** Forget a run that is due. */
  cancel(): void
}

/**
 * Many calls, one run: `run` is called once `quiet` ms passed without another call, and at the latest `longest` ms
 * after the first of them (so a steady stream is still reported). With `quiet` 0 it is a throttle: one run per `longest`.
 */
export function coalesce(run: () => void, quiet: number, longest: number): Coalesced {
  let timer: NodeJS.Timeout | null = null
  let first = 0
  let last = 0
  const fire = (): void => {
    const now = performance.now()
    const due = Math.min(quiet > 0 ? last + quiet : Infinity, first + longest)
    if (now < due - 1) {
      timer = setTimeout(fire, due - now)
      return
    }
    timer = null
    run()
  }
  const call = (() => {
    last = performance.now()
    // A pending timer looks at `last` when it fires, instead of being set anew on every call.
    if (timer) return
    first = last
    timer = setTimeout(fire, quiet > 0 ? Math.min(quiet, longest) : longest)
  }) as Coalesced
  call.cancel = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  call.flush = () => {
    if (!timer) return
    call.cancel()
    run()
  }
  return call
}
