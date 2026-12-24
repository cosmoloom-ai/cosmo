import { AppConfig } from '../../core/config'
import { currentBranch, isInRepository, userAsked } from '../../core/git'
import * as integrations from '../../core/integrations'
import { RunSpec } from '../../core/orchestrator'
import { MachineStore, standIn } from '../../core/remote'
import { samePath } from '../../core/util/paths'
import * as workItems from '../../core/work_items'
import * as create from '../../core/worktree_create'
import { worktreeOf } from '../../core/worktree_meta'
import { worktreeConfig } from '../../core/worktree_setup'
import { projectIn } from '../../core/worktrees'
import type { AgentChoice } from '../../shared/agents'
import { type IssueRow, type IssueSource, type LaunchFacts, type LaunchOrder, type LaunchPlace } from '../../shared/launch'
import type { App } from '../app'
import { isTracker, placesOf } from '../git/places'
import { stream } from '../ipc/live'
import { text, why } from '../text'

/** Issues are read again after this long. */
const ISSUES_MS = 60_000
const LISTED = 50

/** Where a session works, as its orchestrator takes it. */
type Where = { root: string } & Pick<RunSpec, 'placement' | 'base' | 'cwd'>

/** Starting work: what the New task window chooses from, and what it starts. */
export const launchFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const known = new Map<string, { at: number; rows: IssueRow[] }>()

  /** The folder an order is for. The worktree of a pull request is made first, with its setup. */
  async function placeOf(root: string, place: LaunchPlace): Promise<Where> {
    const here: Where = { root, placement: 'main', base: null, cwd: null }
    if (place.kind === 'new') return { ...here, placement: 'worktree', base: place.base }
    if (place.kind === 'tree') return { ...here, cwd: projectIn(root, place.path) }
    if (place.kind === 'pull') return { ...here, cwd: projectIn(root, await pullTree(root, place.number)) }
    if (place.kind === 'here') return here
    const machine = MachineStore.user().find(place.id)
    if (!machine) throw new Error(text('launch.no_machine'))
    return { ...here, root: await app.workspaces.open(standIn(machine, place.folder)) }
  }

  async function pullTree(root: string, pr: number): Promise<string> {
    const id = create.start({ root, base: AppConfig.worktreeBase(app.settings.get()), name: '', from: '', pr, issue: null, parent: null, origin: 'pr', cfg: worktreeConfig(storeOf(root)) })
    const job = await until(create.onChange, () => {
      const found = create.jobs().find((one) => one.id === id)
      return found?.state.kind === 'running' ? null : { found }
    })
    const { state, path } = job.found ?? { state: null, path: null }
    if (state?.kind === 'failed') {
      create.dismiss(id)
      throw new Error(state.value)
    }
    if (!path) throw new Error(text('launch.cancelled'))
    // Its setup is on the way: an agent that starts before the packages are there only fails.
    const { trees } = app.git
    await until((listener) => trees.follow(root, listener), () => (trees.setups.get(id)?.failed === null ? null : { over: true }))
    return path
  }

  /** Everything keeps what was chosen last: the agent, its model, what it may do, and whether it gets a worktree of its own. */
  function remember(root: string, { agents, access, place }: LaunchOrder): void {
    const [first] = agents
    // What the settings say of these agents was not chosen here: other agents do not get it.
    const isSet = access !== 'cli' && agents.every(({ agent }) => AppConfig.provider(app.settings.get(), agent).default_permission === access)
    if (first && agents.length === 1) app.agents.setDefault(first.agent)
    for (const { agent, model, effort } of agents) void app.agents.change(agent, { defaults: { model, effort } })
    app.prefs.set({
      ...(!isSet && { access }), launch_with: agents.length > 1 ? agents.map(({ agent }) => agent) : [],
      // Without git there was nothing to choose.
      ...((place.kind === 'new' || place.kind === 'here') && app.workspaces.get(root).ws.isGit() && { new_worktree: place.kind === 'new' })
    })
  }

  /** The issue goes with the worktree once that is there. */
  async function linkTo(root: string, id: string, url: string): Promise<void> {
    const { run } = await until((listener) => app.sessions.on('run', listener), () => {
      const now = app.sessions.run(root, id)
      return now?.state === 'queued' ? null : { run: now }
    })
    if (!run?.cwd || samePath(run.cwd, root)) return
    workItems.add(storeOf(root), worktreeOf(run.cwd) ?? run.cwd, [url])
    app.git.trees.changed(root)
  }

  /** The open issues of a source; of GitHub the pull requests, too: a task can work on the branch of one. */
  async function rowsOf(cwd: string, source: string): Promise<IssueRow[]> {
    const { issues, pulls } = await app.git.forges.open(cwd, source)
    const [open, reviews] = await Promise.allSettled([issues!.list({ filter: '', group: null, search: '', limit: LISTED }), source === 'github' ? pulls!.list('open') : []])
    if (open.status === 'rejected' && (reviews.status === 'rejected' || reviews.value.length === 0)) throw open.reason
    return [
      ...(open.status === 'fulfilled' ? open.value.rows : []).map(({ id, name, title }): IssueRow => ({ id, kind: 'issue', label: name, title })),
      ...(reviews.status === 'fulfilled' ? reviews.value : []).map(({ id, name, title }): IssueRow => ({ id, kind: 'pull', label: name, title }))
    ]
  }

  return {
    call: {
      facts: async (root: string): Promise<LaunchFacts> => {
        const git = app.workspaces.get(root).ws.isGit() && (await isInRepository(root))
        return { git, branch: git ? await currentBranch(root) : null, machines: MachineStore.user().list().filter(({ enabled }) => enabled).map(({ id, label }) => ({ id, name: label })) }
      },

      /** Starts what the window asks for: the project it runs in, and its sessions in the order of the agents. */
      start: (root: string, order: LaunchOrder): Promise<{ root: string; runs: string[] }> => userAsked(async () => {
        const { title, prompt, agents, access, team, place, link } = order
        if (agents.length === 0) throw new Error(text('task.no_agents'))
        // Two agents in one folder would write over each other.
        if (agents.length > 1 && place.kind !== 'new') throw new Error(text('launch.own_worktrees'))
        const where = await placeOf(root, place)
        const orchestrator = app.sessions.of(where.root)
        const spec: RunSpec = { ...RunSpec.default(), title, prompt, team, placement: where.placement, base: where.base, cwd: where.cwd }
        const runs = agents.map(({ agent, model, effort }) => orchestrator.start({ ...spec, seat: { agent, model, effort, permission: access } }))
        remember(root, order)
        if (link !== null) for (const run of runs) void linkTo(where.root, run, link)
        return { root: where.root, runs }
      }),
      /** A chat for a request from another page: the usual agent, in the project's own folder. It is no choice of the user, so none is kept. */
      ask: (root: string, title: string, prompt: string, agent: AgentChoice): string =>
        app.sessions.of(root).start({ ...RunSpec.default(), title, prompt, placement: 'main', seat: agent })
    },
    live: {
      /** Open issues and pull requests of every service the project has, each as soon as it answers. */
      issues: stream<string, IssueSource[], never>((root, send) => {
        let sources: IssueSource[] = []
        let closed = false
        const show = (id: string, change: Partial<IssueSource>): void => {
          sources = sources.map((source) => (source.id === id ? { ...source, ...change } : source))
          if (!closed) send({ set: sources })
        }
        const read = async ({ id, name, cwd, source }: IssueSource): Promise<void> => {
          const key = `${root}\n${id}`
          const last = known.get(key)
          if (last) show(id, { rows: last.rows })
          if (last && performance.now() - last.at < ISSUES_MS) return
          try {
            const rows = await rowsOf(cwd, source)
            known.set(key, { at: performance.now(), rows })
            show(id, { rows, error: null, signIn: null })
          } catch (error) {
            show(id, { rows: last?.rows ?? [], error: why(error), signIn: isSignedOut(error) ? name : null })
          }
        }
        void userAsked(async () => {
          sources = await sourcesOf(root)
          if (!closed) send({ set: sources })
          await Promise.all(sources.map(read))
        })
        return () => {
          closed = true
        }
      })
    }
  }
}

const isSignedOut = (error: unknown): boolean => ['not_connected', 'unauthorized', 'not_logged_in'].includes((error as { kind?: string }).kind ?? '')

/** Waits until `look` finds something; it looks again whenever `on` tells. */
function until<T>(on: (listener: () => void) => () => void, look: () => T | null): Promise<T> {
  return new Promise((done) => {
    let over = false
    const again = (): void => {
      const found = over ? null : look()
      if (found === null) return
      over = true
      // Not within the call that told us.
      queueMicrotask(() => stop())
      done(found)
    }
    const stop = on(again)
    again()
  })
}

/** The repositories of the project with issues, then the trackers the user connected. */
async function sourcesOf(root: string): Promise<IssueSource[]> {
  const connected = new Set(integrations.connections().map(integrations.Connection.slot))
  const { issues } = await placesOf(root)
  const several = new Set(issues.map(({ cwd }) => cwd)).size > 1
  return issues.filter(({ kind, source }) => kind === 'list' && (!isTracker(source) || connected.has(source))).map(({ id, name, hint, cwd, source }) => ({
    id, name: several && !isTracker(source) && hint ? `${name} · ${hint}` : name, cwd, source, rows: null, error: null, signIn: null
  }))
}
