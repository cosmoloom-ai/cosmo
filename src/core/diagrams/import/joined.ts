/** Things found to be the same net, joined step by step (union-find). Each is known by its number. */
export class Joined {
  private numbers = new Map<string, number>()
  private up: number[] = []

  /** The number of the thing called `key`, a new one the first time. */
  number(key: string): number {
    let n = this.numbers.get(key)
    if (n === undefined) this.numbers.set(key, (n = this.up.push(this.up.length) - 1))
    return n
  }

  /** The one that stands for all `n` is joined with. */
  root(n: number): number {
    const { up } = this
    while (up[n] !== n) n = up[n] = up[up[n]!]!
    return n
  }

  join(a: number, b: number): void {
    this.up[this.root(a)] = this.root(b)
  }
}
