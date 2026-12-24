import fs from 'node:fs'
import path from 'node:path'
import { Revisions } from './events'
import { repository } from './git'
import { Store } from './store'
import { WorkspaceWatcher } from './watch'
import { WorkspaceLock } from './workspace/lock'
import { worktreeConfigAsWritten } from './worktree_setup'

export { processAlive, processStarted, startedBy } from './pid'
export { WorkspaceInUse, type WorkspaceLock } from './workspace/lock'

/** Commands that come with a repository, and run on this computer once the user trusts the workspace. */
export interface RepoCode {
  setup: string[]
  archive: string[]
}

export const RepoCode = {
  isEmpty: ({ setup, archive }: RepoCode): boolean => setup.length + archive.length === 0
}

/** An opened project folder. */
export class Workspace {
  /** What changes in it. */
  readonly events = new Revisions()

  private constructor(
    readonly root: string,
    readonly store: Store
  ) {}

  /** Throws for a path that is no folder: one of a drive that is not there would otherwise be made anew, empty. */
  static open(folder: string): Workspace {
    if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${folder} is not a folder`)
    const root = fs.realpathSync.native(folder)
    const store = new Store(root)
    store.ensure()
    return new Workspace(root, store)
  }

  /** Report what others change on disk as `events`, until the returned watcher is closed. */
  watch(): WorkspaceWatcher {
    return WorkspaceWatcher.start(this.root, this.events)
  }

  name(): string {
    return path.basename(this.root) || this.root
  }

  /** It is a repository, or a folder inside one. */
  isGit(): boolean {
    return repository(this.root) !== null
  }

  /** What trusting the workspace would run. */
  repoCode(): RepoCode {
    const { setup, archive } = worktreeConfigAsWritten(this.store)
    return { setup, archive }
  }

  /** Take this workspace for this app. Throws `WorkspaceInUse` when another Cosmo has it open. */
  lock(): Promise<WorkspaceLock> {
    return WorkspaceLock.acquire(this.store.path('app.lock'))
  }
}
