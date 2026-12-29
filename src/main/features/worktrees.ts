import * as cleanup from '../../core/cleanup'
import { headsUp } from '../../core/conflict_radar'
import { mayRead, repository, samePath, userAsked } from '../../core/git'
import { now } from '../../core/model'
import { RunState } from '../../core/orchestrator'
import { defaultBaseRef } from '../../core/source_control'
import * as workItems from '../../core/work_items'
import * as create from '../../core/worktree_create'
import { displayName, forget, key, load, update, updateEach, updateFile } from '../../core/worktree_meta'
import { type DefaultTab, runScripts, scriptText, withoutSetup, worktreeConfig, worktreeConfigAsWritten } from '../../core/worktree_setup'
import { checkRemoval, defaultBase, inspectRemoval, projectIn, remove } from '../../core/worktrees'
import { inside } from '../../core/util/paths'
import { tabColorOf } from '../../shared/terminals'
import type { CleanupRow, CleanupState, Doomed, NewTree, NewTreeForm, Removals, TreeList, TreeLoss } from '../../shared/worktrees'
import type { App } from '../app'
import { inUse } from '../git/in_use'
import { tellAgent } from '../git/tell'
import { snapshot } from '../ipc/live'
import { text, why } from '../text'

const HOUR_MS = 3_600_000
/** The end of a setup script's output that is told when it fails. */
const TOLD_LINES = 12
/** The last line of a running one is shown anew at most this often. */
const LINE_MS = 700

/** The worktrees of a project: making them, removing them, tidying up, and where they get into each other's way. */
export const worktreesFeature = (app: App) => {
  const { git: repo } = app
  const { trees } = repo
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const runsIn = (root: string, folder: string) => app.sessions.of(root).runs().filter((run) => inside(run.cwd || root, folder))
  /** How far the base went ahead of its remote, as it was offered, by project: what Sync acts on, and Undo. */
  const offered = new Map<string, create.Divergence>()

  trees.on('conflict', ({ root, names: [a, b], file }) => app.messages.tell({ title: text('radar.toast', { a, b, file }), tone: 'info', on: { root, page: { place: 'home', view: 'board' } } }))
  create.onChange(() => {
    for (const job of create.jobs()) if (job.state.kind === 'done' && !job.handled) void finish(job)
  })
  // Not while everything starts at once.
  setTimeout(() => void cleanAll('startup'), 60_000).unref()
  setInterval(() => void cleanAll('hourly'), HOUR_MS).unref()

  return {
    call: {
      /** What the form for a new worktree starts with. */
      form: async (root: string): Promise<NewTreeForm> => {
        const store = storeOf(root)
        const base = mayRead(root) ? await userAsked(() => defaultBaseRef(root)).catch(() => null) : null
        const divergence = base === null ? null : await userAsked(() => create.baseDivergence(root, base)).catch(() => null)
        if (divergence) offered.set(root, divergence)
        else offered.delete(root)
        return {
          base, setup: { policy: load(store).setup, commands: [scriptText(worktreeConfigAsWritten(store).setup)].filter(Boolean) },
          behind: divergence && { local: divergence.local, remote: divergence.remote, commits: divergence.local_only }
        }
      },
      /** Brings the local base to its remote; its own commits stay on a backup branch, whose name comes back. */
      syncBase: async (root: string): Promise<{ backup: string; undo: string }> => {
        const divergence = offered.get(root)
        if (!divergence) throw new Error(text('undo.gone'))
        const backup = await create.syncBase(root, divergence)
        offered.delete(root)
        return { backup, undo: repo.undo.add(() => create.undoSync(root, divergence)) }
      },
      /** The repository a project's folder lies in when it is not its top folder: a worktree is a checkout of all of it. */
      above: (root: string): string | null => {
        const top = repository(app.workspaces.get(root).root)?.top
        return top === undefined || samePath(top, root) ? null : top
      },
      /** Branches and commits to start from. */
      starts: (root: string, query: string): Promise<create.RefChoice[]> => userAsked(() => create.searchRefs(app.workspaces.get(root).root, query)),
      emoji: (prefix: string): [code: string, emoji: string][] => create.shortcodeMatches(prefix, 8),

      /** Makes a worktree in the background; the job's id. */
      create(root: string, { name, from, pr, issue, parent, status, setup }: NewTree): number {
        const cfg = worktreeConfig(storeOf(root))
        return create.start({ root, base: app.settings.get().worktree_dir || defaultBase(), name, from, pr, issue, parent, status, origin: pr === null ? 'app' : 'pr', cfg: setup ? cfg : withoutSetup(cfg) })
      },
      cancel: (id: number): void => create.cancel(id),
      retry: (id: number): number | null => create.retry(id),
      dismiss: (id: number): void => {
        trees.setups.delete(id)
        create.dismiss(id)
      },

      /** What removing a worktree would lose. */
      inspect: async (root: string, folder: string): Promise<TreeLoss> => ({
        ...(await userAsked(() => inspectRemoval(known(root, folder)))),
        agents: runsIn(root, folder).filter(({ state }) => RunState.isLive(state)).map(({ title }) => title),
        terminals: cleanup.terminalsOf(storeOf(root)).filter((cwd) => inside(cwd, folder)).length,
        archive: worktreeConfig(storeOf(root)).archive.length > 0
      }),
      /** Removes a worktree the user confirmed; its branch goes when it is merged. The branch that stayed, if one did. */
      remove: async (root: string, folder: string, force: boolean): Promise<string | null> => {
        await refuseChanged(root, [{ path: folder, force }])
        return removeOne(root, known(root, folder), force)
      },
      /** Removes several the user confirmed. Every one is looked at again before the first goes: none goes when one has changes by now that the user was not told of. */
      removeAll: async (root: string, doomed: Doomed[]): Promise<Removals> => {
        await refuseChanged(root, doomed)
        const result: Removals = { removed: 0, kept: [], failed: [] }
        for (const { path, force } of doomed) {
          try {
            const kept = await removeOne(root, known(root, path), force)
            result.removed++
            if (kept !== null) result.kept.push(kept)
          } catch (error) {
            result.failed.push(why(error))
          }
        }
        return result
      },
      /** Deletes branches git kept, as they have commits that are nowhere else; those that could not go. */
      deleteBranches: (root: string, names: string[]): Promise<[branch: string, why: string][]> => create.forceDeleteBranches(app.workspaces.get(root).root, names),

      rename: (root: string, folder: string, name: string): void => told(root, () => update(storeOf(root), folder, (meta) => void (meta.name = name.trim() || null))),
      setPinned: (root: string, folder: string, pinned: boolean): void => told(root, () => update(storeOf(root), folder, (meta) => void (meta.pinned = pinned))),
      setMuted: (root: string, folders: string[], muted: boolean): void => told(root, () => updateEach(storeOf(root), folders, (meta) => void (meta.muted = muted))),
      setStatus: (root: string, folders: string[], status: string): void => told(root, () => updateEach(storeOf(root), folders, (meta) => void (meta.status = status))),
      /** Takes away what an agent said of where it is; the next one says it anew. */
      clearCard: (root: string, folder: string): void => told(root, () => update(storeOf(root), folder, (meta) => void Object.assign(meta, { comment: '', status: null }))),
      setParent: (root: string, folder: string, parent: string | null): void => told(root, () => updateFile(storeOf(root), (file) => {
        if (parent !== null && file.wouldCycle(folder, parent)) throw new Error(text('wt.parent_loop'))
        const meta = file.get(folder)
        meta.parent = parent === null ? null : key(parent)
        file.worktrees.set(key(folder), meta)
      })),
      link: (root: string, folder: string, url: string): void => told(root, () => void workItems.add(storeOf(root), folder, [url.trim()])),
      unlink: (root: string, folder: string, url: string): void => told(root, () => void workItems.remove(storeOf(root), folder, url)),

      /** Tells the agent of a worktree who else changes its code; the session that was told. */
      warn: async (root: string, folder: string): Promise<string> => {
        const { trees: all } = await trees.list(root)
        const tree = all.find(({ path }) => samePath(path, folder))
        if (!tree?.clashes.length) throw new Error(text('radar.none_now'))
        return tellAgent(repo, { root, cwd: folder, run: null, title: text('radar.title'), prompt: headsUp(tree.clashes.map(({ name, files }) => [name, files])) })
      },

      setRules: (rules: cleanup.Rules): void => cleanup.Settings.update((settings) => void (settings.rules = cleanup.Rules.normalized(rules))),
      setProjectRules: (root: string, policy: cleanup.ProjectPolicy): void => cleanup.setProjectPolicy(storeOf(root), policy),
      cleanup: (root: string): CleanupState => {
        const { rules, runs } = cleanup.Settings.load()
        return { rules, runs: runs.filter((run) => samePath(run.root, root)), project: cleanup.projectPolicy(storeOf(root)) }
      },
      /** What the rules would remove now; with `rules`, what these would. */
      previewCleanup: async (root: string, rules: cleanup.Rules | null): Promise<CleanupRow[]> => {
        const live = await liveOf(root)
        const candidates = await userAsked(() => cleanup.scan(root, storeOf(root), live(), true))
        const policy = cleanup.policyFor(storeOf(root))
        return cleanup.preview(candidates, rules ? { ...policy, rules } : policy, now()).filter(({ candidate }) => !candidate.is_main).map(({ candidate: { path, name, branch, size }, evaluation }) => ({
          path, name, branch, size, goes: evaluation.action === 'delete', reason: evaluation.reason,
          cause: evaluation.action === 'keep' ? evaluation.cause : null, waiting: evaluation.action === 'keep' ? evaluation.waiting : null
        }))
      },
      cleanNow: (root: string) => clean(root, 'run_now')
    },
    live: {
      list: snapshot<string, TreeList>((root) => trees.shown(root), (root, changed) => trees.follow(root, changed))
    }
  }

  function told(root: string, change: () => void): void {
    change()
    trees.changed(root)
  }

  /** Every one is looked at before the first goes: what the user was not shown (no `force`) is not lost. */
  async function refuseChanged(root: string, doomed: readonly Doomed[]): Promise<void> {
    const changed = await Promise.all(doomed.map(async ({ path, force }) => {
      if (force) return []
      const { dirty, unchecked } = await userAsked(() => inspectRemoval(known(root, path)))
      return dirty.length > 0 || unchecked !== null ? [displayName(load(storeOf(root)).get(path), null, path)] : []
    }))
    const names = changed.flat().join(', ')
    if (names) throw new Error(text('worktrees.changed_since', { names }))
  }

  async function removeOne(root: string, path: string, force: boolean): Promise<string | null> {
    // What would be refused is refused before anybody's work is stopped for it.
    await userAsked(() => checkRemoval(root, path, force))
    for (const run of runsIn(root, path)) if (RunState.isLive(run.state)) app.sessions.of(root).stop(run.id)
    const { branch_kept } = await repo.once([path, 'remove'], () => userAsked(() => remove(root, path, worktreeConfig(storeOf(root)), force, true)))
    forget(storeOf(root), path)
    trees.changed(root)
    return branch_kept
  }

  /** A folder the window names, only when it is a checkout of this project. */
  function known(root: string, folder: string): string {
    if (samePath(folder, app.workspaces.get(root).root)) throw new Error(text('wt.not_main'))
    return folder
  }

  /** A worktree is there: when it is new its setup runs, and then its terminals open. */
  async function finish({ id, branch, is_new, path, req: { root, cfg } }: create.Job): Promise<void> {
    create.markHandled(id)
    trees.changed(root)
    if (path === null || !is_new || !app.workspaces.find(root)) return
    const folder = projectIn(root, path)
    if (cfg.setup.length > 0 && !(await setUp(id, branch, root, folder, cfg.setup))) return
    if (app.workspaces.find(root)) for (const tab of cfg.tabs) openTab(root, folder, tab)
  }

  /** Runs the setup; whoever looks at the list sees what it prints last, and why it failed. */
  async function setUp(id: number, name: string, root: string, folder: string, commands: string[]): Promise<boolean> {
    const lines: string[] = []
    const show = (failed: string | null): void => {
      trees.setups.set(id, { id, name, step: 'setup', line: lines.findLast((line) => line.trim()), failed })
      trees.changed(root)
    }
    let shown = Date.now()
    show(null)
    const ran = await runScripts(root, folder, commands, (line) => {
      lines.push(line)
      lines.splice(0, lines.length - TOLD_LINES)
      if (Date.now() - shown < LINE_MS) return
      shown = Date.now()
      show(null)
    }).catch((e: unknown) => (lines.push(why(e)), false))
    if (!ran) show(lines.join('\n'))
    else {
      trees.setups.delete(id)
      trees.changed(root)
    }
    return ran
  }

  /** A terminal every new worktree of the project starts with; the user stays where they are. */
  function openTab(root: string, folder: string, { title, command, color }: DefaultTab): void {
    const id = app.terminals.create(root, { folder })
    const shells = app.terminals.of(root)
    if (title) shells.rename(id, title)
    const look = color && tabColorOf(color)
    if (look) shells.dress(id, { color: look })
    if (command) shells.runLine(id, command)
  }

  /** What the app knows of a project's worktrees, asked again before each one goes. */
  async function liveOf(root: string): Promise<() => cleanup.Live> {
    const [open, merged] = await Promise.all([create.cardPrs(root), cleanup.mergedPrs(root)])
    // A terminal may have gone elsewhere since it was opened.
    return () => ({ ...inUse(root, app.sessions.of(root).runs(), (id) => app.sessions.isOnScreen(root, id), open, merged), terminals: app.terminals.folders(root) })
  }

  async function clean(root: string, trigger: cleanup.Trigger): Promise<cleanup.Run> {
    const live = await liveOf(root)
    const report = await cleanup.run(root, storeOf(root), live, trigger, now())
    if (report.removed > 0) trees.changed(root)
    return report
  }

  /** The rules the user turned on, for every open project they trust. */
  async function cleanAll(trigger: cleanup.Trigger): Promise<void> {
    if (!cleanup.scheduledDue(cleanup.Settings.load(), now())) return
    cleanup.Settings.update((settings) => void (settings.last_scheduled = now()))
    for (const { root } of app.workspaces.all()) {
      if (!mayRead(root)) continue
      const { removed } = await clean(root, trigger).catch(() => ({ removed: 0 }))
      if (removed > 0) app.messages.tell({ title: text('cleanup.removed_n', { n: removed }), tone: 'info' })
    }
  }
}
