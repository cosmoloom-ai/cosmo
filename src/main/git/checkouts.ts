import { samePath } from '../../core/git'
import { repository } from '../../core/git/places'
import { Revisions } from '../../core/events'
import { WorkspaceWatcher } from '../../core/watch'
import type { Workspaces } from '../workspaces'

/** `paths`: the files that changed, from the checkout's top; empty: anything may have. */
type Listener = (paths: readonly string[]) => void

interface Followed {
  listeners: Set<Listener>
  stop: () => void
  /** What was read since the last change. */
  known: Map<string, Promise<unknown>>
}

/** The checkouts somebody looks at: each is watched once, and what was read of it is kept until something in it changes. */
export class Checkouts {
  private readonly followed = new Map<string, Followed>()

  constructor(private readonly workspaces: Workspaces) {}

  /** The top folder of the checkout `cwd` is in; `cwd` itself outside git. */
  top(cwd: string): string {
    return repository(cwd)?.top ?? cwd
  }

  /** The checkout that tells the default branch for `top`: the project's, or `top` itself when it is of another repository. */
  mainOf(root: string, top: string): string {
    const [project, own] = [repository(root), repository(top)]
    return project && own && samePath(project.common_dir, own.common_dir) ? root : top
  }

  /** Calls back when files, the index, HEAD or a branch of the checkout change, whoever changed them. */
  follow(cwd: string, listener: Listener): () => void {
    const top = this.top(cwd)
    const one = this.followed.get(top) ?? this.start(top)
    one.listeners.add(listener)
    return () => {
      one.listeners.delete(listener)
      if (one.listeners.size > 0 || this.followed.get(top) !== one) return
      this.followed.delete(top)
      one.stop()
    }
  }

  private start(top: string): Followed {
    const one: Followed = { listeners: new Set(), stop: () => {}, known: new Map() }
    this.followed.set(top, one)
    const open = this.workspaces.all().find(({ root }) => samePath(root, top))
    if (open) {
      one.stop = open.ws.events.on('change', ({ domain, ids }) => {
        if (domain === 'git') this.changed(top, ids)
      })
      return one
    }
    const revisions = new Revisions()
    revisions.on('change', ({ domain, ids }) => {
      if (domain === 'git') this.changed(top, ids)
    })
    const watcher = WorkspaceWatcher.start(top, revisions)
    one.stop = () => watcher.close()
    return one
  }

  /** Cosmo changed something itself: what shows it need not wait for the disk to tell. */
  changed(cwd: string, paths: readonly string[] = []): void {
    const one = this.followed.get(this.top(cwd))
    if (!one) return
    one.known.clear()
    for (const listener of one.listeners) listener(paths)
  }

  /** What `make` reads of a checkout, once for all who ask until it changes. Where nobody looks, it is read each time. */
  read<T>(cwd: string, name: string, make: (top: string) => Promise<T>): Promise<T> {
    const top = this.top(cwd)
    const known = this.followed.get(top)?.known
    const kept = known?.get(name) as Promise<T> | undefined
    if (kept) return kept
    const value = make(top)
    known?.set(name, value)
    value.catch(() => {
      if (known?.get(name) === value) known.delete(name)
    })
    return value
  }
}
