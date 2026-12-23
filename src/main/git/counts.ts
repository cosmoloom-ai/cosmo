import { Emitter } from '../../core/util/emitter'
import { openPulls } from '../../core/worktree_create'
import type { Count, CountedPart, ListKey } from '../../shared/forge'
import type { Live } from '../../shared/ipc'
import type { Forges } from './forge'

type Key = Pick<ListKey, 'root' | 'cwd' | 'source'>
type Counted = Key & { part: CountedPart }
type Length = Pick<Count, 'n' | 'more'>

/** The services are asked for this many at a time, or a multiple of it: a list that ends there may go on. */
const PAGE = 50

/**
 * How many open pull requests and issues there are, as far as a list of them was read for something else. Nothing is asked for a
 * number: what nobody has read is not known.
 */
export class Counts extends Emitter<{ change: { root: string } }> {
  private readonly known = new Map<string, Count & { root: string }>()
  /** Lists that are read again by themselves. */
  private readonly open = new Map<string, number>()

  constructor(forges: Forges) {
    super()
    // The cards of the worktrees are read with every open pull request.
    openPulls.on('read', ({ root, n }) => this.set({ root, part: 'pulls', cwd: root, source: 'github' }, { n, more: false }))
    // Something was done, and nobody looks at the list any more: its number may be another one now.
    forges.on('change', ({ root }) => {
      const old = [...this.known].filter(([id, count]) => count.root === root && !this.open.get(id))
      for (const [id] of old) this.known.delete(id)
      if (old.length) this.emit('change', { root })
    })
  }

  of(root: string): Count[] {
    return [...this.known.values()].filter((count) => count.root === root).map(({ root: _, ...count }) => count)
  }

  /** The same list, with its length kept; `lengthOf` is null when it is not the whole list of what is open. */
  counting<K extends Key, T>(part: CountedPart, list: Live<K, T>, lengthOf: (key: K, value: T) => Length | null): Live<K, T> {
    return {
      open: (key, send) => {
        const { root, cwd, source } = key
        const id = idOf({ part, root, cwd, source })
        this.open.set(id, (this.open.get(id) ?? 0) + 1)
        const stop = list.open(key, (update) => {
          const length = 'set' in update ? lengthOf(key, update.set) : null
          if (length) this.set({ part, root, cwd, source }, length)
          send(update)
        })
        return () => {
          this.open.set(id, this.open.get(id)! - 1)
          stop()
        }
      }
    }
  }

  private set(of: Counted, { n, more }: Length): void {
    const count = { ...of, n, more: more || (n > 0 && n % PAGE === 0) }
    const before = this.known.get(idOf(of))
    if (before?.n === count.n && before.more === count.more) return
    this.known.set(idOf(of), count)
    this.emit('change', { root: of.root })
  }
}
const idOf = ({ part, root, cwd, source }: Counted): string => JSON.stringify([part, root, cwd, source])
