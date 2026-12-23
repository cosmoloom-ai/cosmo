import type { Store } from './store'
import { fields, list, mapOf } from './util/fields'
import { comparable } from './util/paths'

const withoutNulls = (item: unknown): unknown => Object.fromEntries(Object.entries(item as object).filter(([, value]) => value !== null))

/** A JSON file under `.cosmo/` that keeps a list per worktree: `{ "worktrees": { "<path>": [ … ] } }`. */
export class WorktreeLists<T extends object> {
  constructor(
    private file: string,
    private from: (raw: unknown) => T
  ) {}

  /** Every worktree's list, by its key. */
  all(store: Store): Map<string, T[]> {
    return store.readJson(this.file, this.read).worktrees
  }

  of(store: Store, worktree: string): T[] {
    return this.all(store).get(comparable(worktree)) ?? []
  }

  /** Change a worktree's list in place, under the file's lock; an emptied list goes. */
  update<R>(store: Store, worktree: string, change: (items: T[]) => R): R {
    const key = comparable(worktree)
    return store.updateJson(this.file, this.read, ({ worktrees }) => {
      const items = worktrees.get(key) ?? []
      const result = change(items)
      if (items.length) worktrees.set(key, items)
      else worktrees.delete(key)
      return result
    })
  }

  private read = (raw: unknown): { worktrees: Map<string, T[]> } => {
    const worktrees = mapOf((items) => list(items, this.from))(fields(raw).worktrees)
    const toJSON = (): unknown => ({
      worktrees: Object.fromEntries([...worktrees].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, items]) => [key, items.map(withoutNulls)]))
    })
    return Object.defineProperty({ worktrees }, 'toJSON', { value: toJSON })
  }
}
