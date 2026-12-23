/**
 * Lets long work stop now and then, so that input, terminals and windows stay quick while it runs:
 * `for (…) { …; if (slices.over()) await slices.pause() }`.
 */
export class Slices {
  private since = performance.now()

  constructor(private ms = 8) {}

  /** Whether the work has run long enough without a pause. */
  over(): boolean {
    return performance.now() - this.since > this.ms
  }

  async pause(): Promise<void> {
    await new Promise<void>((resume) => setImmediate(resume))
    this.since = performance.now()
  }
}

/** `items.map(change)` for long lists. */
export async function mapInSlices<T, R>(items: Iterable<T>, change: (item: T) => R): Promise<R[]> {
  const slices = new Slices()
  const out: R[] = []
  for (const item of items) {
    out.push(change(item))
    if (slices.over()) await slices.pause()
  }
  return out
}
