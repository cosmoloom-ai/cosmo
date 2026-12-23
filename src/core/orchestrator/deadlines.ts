/** Rules about time. Of the ones that do not hold yet it keeps when the first will. */
export class Deadlines {
  next = Infinity

  /** Whether `ms` have reached `needed`. */
  passed(ms: number | null, needed: number): boolean {
    if (ms === null) return false
    if (ms < needed) this.next = Math.min(this.next, needed - ms)
    return ms >= needed
  }
}
