import { Notes, type Status } from '../../core/pane_api'
import type { Layout } from '../../core/shells'
import { FLOATING } from '../../shared/terminals'

/** Numbers for things by their key, each given once. */
class Numbers {
  private readonly given = new Map<string, number>()

  of(key: string): number {
    const n = this.given.get(key) ?? this.given.size + 1
    this.given.set(key, n)
    return n
  }

  key(n: number): string | null {
    return [...this.given].find(([, given]) => given === n)?.[0] ?? null
  }
}

interface Shelf {
  terminals: Numbers
  agents: Numbers
  tabs: WeakMap<Layout, number>
  last_tab: number
}

/**
 * What callers know things by while Cosmo runs: a number for each workspace, tab, terminal and session, the names agents were given,
 * and notes. A number is never given to something else, so a handle a script kept leads to what it meant or to nothing.
 */
export class Book {
  private readonly roots = new Numbers()
  private readonly shelves = new Map<string, Shelf>()
  private readonly statuses = new Map<string, { status: Status; seq: number }>()
  private readonly notes = new Map<string, Notes>()
  /** The names agents were given, by their session. */
  readonly names = new Map<string, string>()

  /** 0: the floating terminals, which are in no workspace. */
  workspace(root: string): number {
    return root === FLOATING ? 0 : this.roots.of(root)
  }

  rootOf(n: number): string | null {
    return n === 0 ? FLOATING : this.roots.key(n)
  }

  private shelf(root: string): Shelf {
    const shelf = this.shelves.get(root) ?? { terminals: new Numbers(), agents: new Numbers(), tabs: new WeakMap(), last_tab: 0 }
    this.shelves.set(root, shelf)
    return shelf
  }

  terminal(root: string, id: string): number {
    return this.shelf(root).terminals.of(id)
  }

  agent(root: string, run: string): number {
    return this.shelf(root).agents.of(run)
  }

  tab(root: string, layout: Layout): number {
    const shelf = this.shelf(root)
    const n = shelf.tabs.get(layout) ?? ++shelf.last_tab
    shelf.tabs.set(layout, n)
    return n
  }

  /** The id behind a terminal's or an agent's number. */
  idOf(root: string, kind: 'term' | 'agent', n: number): string | null {
    const shelf = this.shelf(root)
    return (kind === 'term' ? shelf.terminals : shelf.agents).key(n)
  }

  /** How often the status of a session changed, this one included. */
  statusSeq(run: string, status: Status): number {
    const last = this.statuses.get(run)
    if (last?.status === status) return last.seq
    const seq = (last?.seq ?? 0) + 1
    this.statuses.set(run, { status, seq })
    return seq
  }

  /** The notes on a workspace (its folder), a terminal or a session. */
  notesOn(key: string): Notes {
    const notes = this.notes.get(key) ?? new Notes()
    this.notes.set(key, notes)
    return notes
  }

  /** The notes as a field of a record; nothing when there are none. */
  notesField(key: string): { notes?: object } {
    const notes = this.notes.get(key)
    notes?.expire()
    const shown = notes?.asJson()
    return shown ? { notes: shown } : {}
  }

  /** A session is gone for good. */
  forget(run: string): void {
    this.names.delete(run)
    this.statuses.delete(run)
    this.notes.delete(run)
  }
}
