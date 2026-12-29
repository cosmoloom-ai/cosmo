import { type CardPr, cardPrs, type CreateRequest, jobs, onChange } from '../../core/worktree_create'
import { ClashKind, RadarCache, Report } from '../../core/conflict_radar'
import { mayRun, samePath } from '../../core/git'
import { RunState } from '../../core/orchestrator'
import { sleep } from '../../core/util/async'
import { Emitter } from '../../core/util/emitter'
import { defaultBaseRef, normalizeBaseRef } from '../../core/source_control'
import * as taskFolders from '../../core/task_folders'
import * as workItems from '../../core/work_items'
import { displayName, key, load } from '../../core/worktree_meta'
import { list as worktrees } from '../../core/worktrees'
import { StatusReader } from '../../core/worktrees/status'
import type { Tree, TreeJob, TreeList, TreeMember } from '../../shared/worktrees'
import type { Sessions } from '../sessions'
import type { Workspaces } from '../workspaces'

/** Agents save files all the time: the list is read again at most this often. */
const GAP_MS = 3000
/** What nothing here notices is seen after this long. */
const AGAIN_MS = 30_000
const PULLS_MS = 60_000
/** So long the first look waits for the states of all checkouts. */
const STATES_MS = 100

interface Project {
  /** The list was there once. */
  read: boolean
  reader: StatusReader
  radar: RadarCache
  /** What its worktrees are called, by folder. */
  names: Map<string, string>
  pulls: Map<string, CardPr>
  pullsAt: number
  /** Jobs whose setup runs now, or did not work. */
  listeners: Set<() => void>
  stop: () => void
}

/** Two worktrees that change the same lines. */
interface Conflict {
  root: string
  names: [string, string]
  file: string
}

/** The worktrees of the projects somebody looks at, or where several agents work at the same time. */
export class Trees extends Emitter<{ conflict: Conflict }> {
  private readonly projects = new Map<string, Project>()
  /** Setup scripts that run in new worktrees, or failed there. */
  readonly setups = new Map<number, TreeJob>()
  /** Pairs of worktrees that were told to be in conflict, and how to stop looking for more. */
  private readonly told = new Set<string>()
  private readonly watched = new Map<string, () => void>()

  constructor(private readonly workspaces: Workspaces, private readonly sessions: Sessions) {
    super()
    sessions.on('change', ({ root }) => this.watch(root))
    workspaces.on('change', () => [...this.watched.keys()].forEach((root) => this.watch(root)))
  }

  /** Agents that work side by side may change the same lines: that is looked for even when nobody has the list open. */
  private watch(root: string): void {
    const isOpen = this.workspaces.find(root) !== null
    const places = new Set(isOpen ? this.sessions.of(root).runs().filter(({ state }) => RunState.isLive(state)).map(({ cwd }) => cwd || root) : [])
    const stop = this.watched.get(root)
    if (places.size > 1) {
      if (stop) return
      const look = (): void => void (this.sessions.inFront && this.list(root).catch(() => {}))
      this.watched.set(root, this.follow(root, look))
      return look()
    }
    if (!stop) return
    this.watched.delete(root)
    stop()
  }

  /** Tells of worktrees that began to change the same lines, once each. */
  private tellConflicts(root: string, { radar, names }: Project): void {
    const { checkouts, meetings } = radar.get()
    for (const { a, b, clashes } of meetings) {
      const clash = clashes.find(({ kind }) => ClashKind.isConflict(kind))
      const pair = [checkouts[a]!.path, checkouts[b]!.path]
      const id = pair.join('\n')
      if (!clash || this.told.has(id)) continue
      this.told.add(id)
      this.emit('conflict', { root, names: pair.map((path) => names.get(path) ?? path) as [string, string], file: clash.path })
    }
  }

  follow(root: string, listener: () => void): () => void {
    const project = this.projects.get(root) ?? this.start(root)
    project.listeners.add(listener)
    return () => {
      project.listeners.delete(listener)
      if (project.listeners.size > 0 || this.projects.get(root) !== project) return
      this.projects.delete(root)
      project.stop()
    }
  }

  private start(root: string): Project {
    const project: Project = { read: false, reader: new StatusReader(), radar: new RadarCache(), names: new Map(), pulls: new Map(), pullsAt: -Infinity, listeners: new Set(), stop: () => {} }
    let timer: NodeJS.Timeout | null = null
    const tell = (): void => project.listeners.forEach((listener) => listener())
    const later = (): void => void (timer ??= setTimeout(() => ((timer = null), tell()), GAP_MS))
    const { ws } = this.workspaces.get(root)
    const stops = [
      ws.events.on('change', ({ domain }) => {
        if (domain === 'git') later()
        if (domain === 'worktrees') tell()
      }),
      this.sessions.on('change', (event) => event.root === root && later()),
      this.workspaces.on('change', later),
      this.sessions.on('front', (isInFront) => isInFront && later()),
      project.radar.on('change', () => {
        this.tellConflicts(root, project)
        tell()
      }),
      onChange(tell)
    ]
    const clock = setInterval(() => this.sessions.inFront && later(), AGAIN_MS)
    project.stop = () => {
      stops.forEach((stop) => stop())
      clearInterval(clock)
      if (timer) clearTimeout(timer)
    }
    this.projects.set(root, project)
    return project
  }

  /** Somebody looks at the list now: files saved outside Cosmo since the last look count too. */
  again(root: string): void {
    const project = this.projects.get(root)
    // The first look is on its way.
    if (!project?.read) return
    project.reader = new StatusReader()
    this.changed(root)
  }

  /** Something here changed the worktrees of `root`: whoever shows them reads them again. */
  changed(root: string): void {
    this.projects.get(root)?.listeners.forEach((listener) => listener())
  }

  /**
   * The list for somebody who looks at it. Git starts once for each checkout and goes through its files: where that takes long, the
   * first look shows which there are, and their states follow.
   */
  async shown(root: string): Promise<TreeList> {
    const isFirst = this.projects.get(root)?.read === false
    const whole = this.list(root)
    if (!isFirst) return whole
    const soon = await Promise.race([whole, sleep(STATES_MS)])
    if (soon || (await taskFolders.isMultiRepo(root))) return soon ?? whole
    void whole.then(() => this.changed(root), () => {})
    return this.list(root, false)
  }

  /** `states`: with what git says of each checkout. */
  async list(root: string, states = true): Promise<TreeList> {
    const { ws } = this.workspaces.get(root)
    const project = this.projects.get(root)
    const busy = this.sessions.of(root).runs().filter(({ state }) => RunState.isLive(state)).map(({ cwd }) => cwd || root)
    const [found, several] = await Promise.all([states ? (project?.reader ?? new StatusReader()).read(root, busy) : worktrees(root), taskFolders.isMultiRepo(root)])
    const base = !states || several || found.length === 0 || !mayRun(root) ? null : await defaultBaseRef(root).catch(() => null)
    if (states && project && mayRun(root)) this.lookFurther(root, project, found.filter(({ prunable }) => !prunable).map(({ path }) => path), base)
    const [meta, links] = [load(ws.store), workItems.all(ws.store)]
    const nameOf = (path: string): string => {
      const one = found.find((tree) => samePath(tree.path, path))
      return displayName(meta.get(path), one?.branch ?? null, path)
    }
    if (states && project) {
      project.read = true
      project.names = new Map(found.map(({ path }) => [path, nameOf(path)]))
    }
    const report = project?.radar.get()
    const trees = found.map(async (tree): Promise<Tree> => {
      const about = meta.get(tree.path)
      return {
        path: tree.path, name: nameOf(tree.path), branch: tree.branch, is_main: tree.is_main, locked: tree.locked, gone: tree.prunable, status: tree.status, reading: !states && !tree.prunable,
        comment: about.comment, card: about.status, pinned: about.pinned, muted: about.muted, parent: found.find(({ path }) => key(path) === about.parent)?.path ?? null, pull: (tree.branch !== null && project?.pulls.get(tree.branch)) || null,
        clashes: report ? Report.of(report, tree.path).map(([other, files]) => ({ path: other, name: nameOf(other), files })) : [],
        links: links.get(key(tree.path)) ?? [], members: several ? await membersOf(tree.path) : null
      }
    })
    return { trees: await Promise.all(trees), jobs: this.jobsOf(root), base: base && normalizeBaseRef(base), several }
  }

  /** What takes longer comes after the list: who changes the same code, and what GitHub knows. */
  private lookFurther(root: string, project: Project, paths: string[], base: string | null): void {
    if (base) project.radar.refresh(paths.map((path) => ({ id: path, path })), base)
    if (!this.sessions.inFront || performance.now() - project.pullsAt < PULLS_MS) return
    project.pullsAt = performance.now()
    void cardPrs(root).then((pulls) => {
      const isSame = JSON.stringify([...pulls]) === JSON.stringify([...project.pulls])
      project.pulls = pulls
      if (!isSame) this.changed(root)
    })
  }

  private jobsOf(root: string): TreeJob[] {
    const making = jobs().filter((job) => samePath(job.req.root, root) && (job.state.kind === 'running' || job.state.kind === 'failed'))
    return [
      ...making.map((job): TreeJob => ({ id: job.id, name: job.branch || nameIn(job.req), step: job.step, failed: job.state.kind === 'failed' ? job.state.value : null })),
      ...[...this.setups].filter(([id]) => jobs().some((job) => job.id === id && samePath(job.req.root, root))).map(([, job]) => job)
    ]
  }
}

const nameIn = ({ name, pr }: CreateRequest): string => name.trim() || (pr === null ? '' : `#${pr}`)

async function membersOf(folder: string): Promise<TreeMember[] | null> {
  const task = taskFolders.read(folder)
  if (!task) return null
  return (await taskFolders.status(task)).map(({ member, branch, changes, ahead, error }) => ({ id: member.member_id, path: member.checkout_path, branch, dirty: changes.length, ahead, error }))
}
