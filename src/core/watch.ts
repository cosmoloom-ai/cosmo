import path from 'node:path'
import type { Domain, Revisions } from './events'
import { repository } from './git/places'
import { comparable } from './util/paths'
import { coalesce } from './util/timing'
import { watchTree } from './util/watch_tree'

/**
 * Tells what changed in a workspace on disk, whoever changed it (the app, the `cosmo` command, an agent, an editor, git in
 * a terminal), so that no view has to look by itself.
 */

/** Changes closer together than this are reported once… */
const QUIET_MS = 150
/** …but none waits longer than this, or an agent that writes all the time would hold every report back. */
const LONGEST_MS = 1000
/** With more files than this in one report, a view reads all again anyway. */
const MOST_IDS = 500

/** Build output and dependencies, at any depth. */
const IGNORED = new Set(['target', 'node_modules', '.venv', 'dist', 'build', '.next'])
/** What the design pages show besides `.cosmo/`: the design skills' diagrams and the plan's files. */
const DESIGN_DIRS = new Set(['diagrams', 'ux', 'docs', 'contracts'])
/** Cosmo's own temporary files. */
const PASSING = /(\.lock|\.tmp~|\.corrupt-[^/]*)$/

const COSMO: Record<string, Domain | null> = {
  'tasks.json': 'tasks', 'inbox.json': 'inbox', 'gates.json': 'inbox', 'teams.json': 'crews', 'worktree.json': 'worktrees', memory: 'memory', missions: 'missions',
  // Agents post messages there: the orchestrator should look now.
  bus: 'runs',
  // Written by the orchestrator itself.
  runs: null, worktrees: null, '.gitignore': null
}

/** The parts of a git directory that tell the state of a checkout or its branches; the rest is churn (objects, logs). */
const GIT_STATE = /^(HEAD|[A-Z_]+_HEAD|index|refs|packed-refs|reftable|config|rebase-merge|rebase-apply)$/

/** The domains a changed path (relative to the workspace, with `/`) belongs to; none: it says nothing. */
export function domainsOf(rel: string): Domain[] {
  if (PASSING.test(rel)) return []
  const parts = rel.split('/')
  const [first = '', second = '', third] = parts
  if (first === '.cosmo') {
    // The Screens page writes its thumbnails as it draws.
    if (!second || (second === 'ui' && third === '.thumbs')) return []
    const domain = second in COSMO ? COSMO[second] : 'design'
    return domain ? [domain] : []
  }
  if (first === '.git') return domainsInGit(rel.slice('.git/'.length))
  if (!first || parts.some((part) => IGNORED.has(part))) return []
  return DESIGN_DIRS.has(first) ? ['git', 'design'] : ['git']
}

/** The same for a path in the git directory; `own`: this checkout's part of it, when it is a linked worktree. */
export function domainsInGit(rel: string, own = ''): Domain[] {
  if (PASSING.test(rel)) return []
  const mine = own && rel.startsWith(`${own}/`) ? rel.slice(own.length + 1) : rel
  const [first = ''] = mine.split('/')
  if (first === 'worktrees') return ['worktrees']
  return GIT_STATE.test(first) ? ['git'] : []
}

/** Folders no change of which counts: not even watched where each costs. */
function skipped(rel: string): boolean {
  const parts = rel.split('/')
  if (parts[0] === '.git') return skippedInGit(parts.slice(1))
  return parts[0] !== '.cosmo' && parts.some((part) => IGNORED.has(part))
}

const skippedInGit = (parts: string[]): boolean => /^(objects|logs|hooks|info|lfs|modules)$/.test(parts[parts[0] === 'worktrees' ? 2 : 0] ?? '')

export class WorkspaceWatcher {
  private readonly ends: (() => void)[] = []
  /** What moved since the last report; an empty set: anything. */
  private moved = new Map<Domain, Set<string>>()
  private readonly report = coalesce(() => this.flush(), QUIET_MS, LONGEST_MS)

  private constructor(private readonly revisions: Revisions) {}

  /** Watch `root`; each report bumps the domains that moved, with the paths. Close it when the workspace closes. */
  static start(root: string, revisions: Revisions): WorkspaceWatcher {
    const watcher = new WorkspaceWatcher(revisions)
    watcher.watch(root, domainsOf, skipped)
    // A linked worktree, or a folder inside a repository: its git data is elsewhere.
    const repo = repository(root)
    if (repo && comparable(repo.common_dir) !== comparable(path.join(root, '.git'))) {
      const own = path.relative(repo.common_dir, repo.git_dir).replaceAll('\\', '/')
      watcher.watch(repo.common_dir, (rel) => domainsInGit(rel, own), (rel) => skippedInGit(rel.split('/')))
    }
    return watcher
  }

  close(): void {
    this.report.cancel()
    for (const end of this.ends.splice(0)) end()
  }

  private watch(dir: string, domains: (rel: string) => Domain[], skip: (rel: string) => boolean): void {
    const changed = (rel: string): void => {
      const moved = domains(rel)
      for (const domain of moved) this.note(domain, rel)
      if (moved.length > 0) this.report()
    }
    const lost = (): void => {
      for (const domain of ['git', 'design', 'tasks', 'inbox', 'memory', 'crews', 'missions', 'worktrees', 'runs'] as const) this.moved.set(domain, new Set())
      this.report()
    }
    this.ends.push(watchTree(dir, { changed, lost, skip }))
  }

  private note(domain: Domain, rel: string): void {
    const paths = this.moved.get(domain)
    if (!paths) this.moved.set(domain, new Set([rel]))
    else if (paths.size >= MOST_IDS) paths.clear()
    else if (paths.size > 0) paths.add(rel)
  }

  private flush(): void {
    const moved = this.moved
    this.moved = new Map()
    // Ids of `runs` are runs, and a message on the bus may be for any.
    for (const [domain, paths] of moved) this.revisions.bump(domain, domain === 'runs' ? [] : [...paths])
  }
}
