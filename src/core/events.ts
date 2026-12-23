import { Emitter } from './util/emitter'

/**
 * What can change in a workspace:
 * `runs` run list and states · `chat` items of a session · `design` requirements, plan, diagrams, screens, skills, plugins
 * · `missions` · `git` working tree, index, HEAD, branches · `worktrees` the worktree list or its settings.
 */
export type Domain = 'runs' | 'chat' | 'tasks' | 'inbox' | 'memory' | 'crews' | 'missions' | 'design' | 'git' | 'worktrees'

export interface Change {
  domain: Domain
  /**
   * What moved, so a view can skip what it does not show: run ids for `runs` and `chat`; for changes seen on disk, paths
   * relative to the workspace with `/`. Empty: anything in the domain may have changed.
   */
  ids: readonly string[]
}

/** The change notices of a workspace: an event per change, and a count per domain to tell whether something kept is old. */
export class Revisions extends Emitter<{ change: Change }> {
  private counts = new Map<Domain, number>()

  get(domain: Domain): number {
    return this.counts.get(domain) ?? 0
  }

  bump(domain: Domain, ids: readonly string[] = []): void {
    this.counts.set(domain, this.get(domain) + 1)
    this.emit('change', { domain, ids })
  }
}
