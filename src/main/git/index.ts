import type { Sessions } from '../sessions'
import type { Settings } from '../settings'
import type { Workspaces } from '../workspaces'
import { Authors } from './authors'
import { ChangesReader } from './changes'
import { Checkouts } from './checkouts'
import { DiffReader } from './diffs'
import { Forges } from './forge'
import { Pulls } from './pulls'
import { openSource } from './services'
import { Trees } from './trees'
import { UndoList } from './undo'
import { Viewed } from './viewed'

/** What the features around git share: the checkouts on screen, what was read of them, and what can be taken back. */
export class Git {
  readonly checkouts: Checkouts
  readonly pulls = new Pulls(() => this.sessions.inFront)
  readonly undo = new UndoList()
  readonly viewed = new Viewed()
  readonly authors: Authors
  readonly changes: ChangesReader
  readonly diffs: DiffReader
  readonly trees: Trees
  readonly forges = new Forges(openSource)
  private readonly running = new Map<string, Promise<unknown>>()

  constructor(readonly workspaces: Workspaces, readonly sessions: Sessions, readonly settings: Settings) {
    this.checkouts = new Checkouts(workspaces)
    this.authors = new Authors(sessions)
    this.changes = new ChangesReader(this)
    this.diffs = new DiffReader(this)
    this.trees = new Trees(workspaces, sessions)
  }

  /** One job however often it is asked for while it runs: a second click gets what the first one comes to. */
  once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const running = this.running.get(key) as Promise<T> | undefined
    if (running) return running
    const job = work().finally(() => this.running.delete(key))
    this.running.set(key, job)
    return job
  }
}
