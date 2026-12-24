import type { Sessions } from '../sessions'
import type { Settings } from '../settings'
import type { Workspaces } from '../workspaces'
import { limiter, type Limiter } from '../../core/util/async'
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
  private readonly turns = new Map<string, Limiter>()

  constructor(readonly workspaces: Workspaces, readonly sessions: Sessions, readonly settings: Settings) {
    this.checkouts = new Checkouts(workspaces)
    this.authors = new Authors(sessions)
    this.changes = new ChangesReader(this)
    this.diffs = new DiffReader(this)
    this.trees = new Trees(workspaces, sessions)
  }

  /**
   * One job however often it is asked for while it runs: a second click gets what the first one comes to. `job` names all that makes it
   * this one, the commit or the branch too: another one would else be told as done, and never be.
   */
  once<T>(job: readonly unknown[], work: () => Promise<T>): Promise<T> {
    const key = JSON.stringify(job)
    const running = this.running.get(key) as Promise<T> | undefined
    if (running) return running
    const result = work().finally(() => this.running.delete(key))
    this.running.set(key, result)
    return result
  }

  /** Jobs of one kind, each after the one before it: what a job looks up first (which stash is the third one) stays true until it is done. */
  inTurn<T>(of: string, work: () => Promise<T>): Promise<T> {
    let turn = this.turns.get(of)
    if (!turn) this.turns.set(of, (turn = limiter(1)))
    return turn(work)
  }
}
