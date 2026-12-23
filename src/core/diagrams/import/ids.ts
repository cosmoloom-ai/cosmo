/** Ids for the nodes and edges of a drawing: letters, digits, `_` and `-`, starting with a letter, each given once. */
export class Ids {
  private taken = new Set<string>()
  /** The number to try next for a name asked for before. */
  private next = new Map<string, number>()

  make(name: string, fallback = 'n'): string {
    const base = name.replace(/[^\w-]/g, '_').replace(/_{2,}/g, '_').replace(/^[^A-Za-z]+/, '') || fallback
    let id = base
    let n = this.next.get(base) ?? 2
    while (this.taken.has(id)) id = `${base}-${n++}`
    this.next.set(base, n)
    this.taken.add(id)
    return id
  }
}
