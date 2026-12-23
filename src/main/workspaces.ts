import fs from 'node:fs'
import path from 'node:path'
import { AppConfig, live_runs, workspace_trust } from '../core/config'
import * as home from '../core/home'
import { Roots, workedIn } from '../core/session/history'
import { isMultiRepo } from '../core/task_folders'
import { logWarn } from '../core/store'
import { Emitter } from '../core/util/emitter'
import { canonical, reason, samePath } from '../core/util/paths'
import type { WorkspaceWatcher } from '../core/watch'
import { Workspace, type WorkspaceLock } from '../core/workspace'
import type { RecentFolder, TrustQuestion, WorkspaceInfo, WorkspaceList } from '../shared/app'
import type { Messages } from './messages'
import type { PrefsFile } from './prefs_file'
import type { Settings } from './settings'
import { text, why } from './text'

/** A workspace this app has open: it holds its lock and watches its files. */
export interface OpenWorkspace {
  readonly ws: Workspace
  readonly root: string
}

interface Held extends OpenWorkspace {
  lock: WorkspaceLock
  watcher: WorkspaceWatcher
}

/** Something that lives in every open workspace: there before the workspace is shown, gone before another Cosmo may have it. */
export interface Resident {
  open(ws: Workspace): Promise<void>
  /** All residents have opened it: work may begin, and each hears of it. */
  ready?(root: string): void
  /** `leave`: what can go on without the app does. */
  close(root: string, how: 'stop' | 'leave'): Promise<void>
}

interface Events {
  /** The list, its order, a name or a trust changed. */
  change: void
}

/** So many folders are offered where none is open. */
const FOLDERS_SHOWN = 8

export const asFolder = (folder: string): RecentFolder => ({ path: folder, name: path.basename(folder) || folder, shown: home.short(folder) })

/** The workspaces that are open, in the order the user gave them. */
export class Workspaces extends Emitter<Events> {
  private held: Held[] = []
  private active: string | null = null
  /** Opening the same folder twice at once is one opening. */
  private readonly opening = new Map<string, Promise<OpenWorkspace>>()

  constructor(
    private readonly prefs: PrefsFile,
    private readonly settings: Settings,
    private readonly messages: Messages,
    private readonly residents: readonly Resident[] = []
  ) {
    super()
    workspace_trust.onChange(() => this.emit('change'))
  }

  /** Opens what was open when Cosmo ended, and `folder`, which then is on screen. */
  async restore(folder: string | null): Promise<void> {
    const { open_last, open_workspaces, active_workspace } = this.prefs.get()
    const saved = open_last ? (open_workspaces ?? this.settings.get().recent.slice(0, 1)) : []
    // Side by side, but in the saved order.
    const opened = await Promise.all(saved.map((root) => this.start(root).catch((e: unknown) => void this.messages.tell({ title: why(e), tone: 'err' }))))
    this.held.sort((a, b) => opened.indexOf(a) - opened.indexOf(b))
    this.active = this.held.find(({ root }) => active_workspace && samePath(root, active_workspace))?.root ?? this.held[0]?.root ?? null
    if (folder) await this.open(folder).catch((e: unknown) => this.messages.tell({ title: why(e), tone: 'err' }))
    else if (this.held.length > 0) this.save()
    this.emit('change')
  }

  all(): readonly OpenWorkspace[] {
    return this.held
  }

  /** The folder of the one the user looks at; null when none is open. */
  get onScreen(): string | null {
    return this.active
  }

  find(root: string): OpenWorkspace | null {
    return this.held.find((held) => held.root === root) ?? null
  }

  /** The open workspace a window or a command names. Throws when it is not open (any more). */
  get(root: string): OpenWorkspace {
    const held = this.find(root)
    if (!held) throw new Error(`${root} is not open`)
    return held
  }

  /** Opens a folder, or finds it when it is open, and puts it on screen. Returns its real path, which names it from then on. */
  async open(folder: string): Promise<string> {
    const { root } = await this.start(folder)
    this.active = root
    this.settings.update((config) => void AppConfig.touchRecent(config, root))
    this.save()
    return root
  }

  private start(folder: string): Promise<OpenWorkspace> {
    const known = this.held.find(({ root }) => samePath(root, folder))
    if (known) return Promise.resolve(known)
    const key = path.resolve(folder)
    const running = this.opening.get(key) ?? this.take(folder).finally(() => this.opening.delete(key))
    this.opening.set(key, running)
    return running
  }

  private async take(folder: string): Promise<OpenWorkspace> {
    if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(text('ws.missing', { path: home.short(folder) }))
    const ws = Workspace.open(folder)
    const lock = await ws.lock().catch((e: unknown) => {
      const { kind, pid } = e as { kind?: string; pid?: number }
      throw kind === 'in_use' ? new Error(text('ws.locked', { name: ws.name(), pid: pid || '?' }), { cause: e }) : e
    })
    const held: Held = { ws, root: ws.root, lock, watcher: ws.watch() }
    try {
      for (const resident of this.residents) await resident.open(ws)
      for (const resident of this.residents) resident.ready?.(ws.root)
    } catch (e) {
      await this.release(held, 'stop')
      throw e
    }
    this.held.push(held)
    this.emit('change')
    return held
  }

  /** The one the user looks at now. */
  show(root: string): void {
    if (this.active === root || !this.find(root)) return
    this.active = root
    this.save()
  }

  /** Puts a workspace at another place in the list. */
  move(root: string, to: number): void {
    const held = this.held.find((other) => other.root === root)
    if (!held) return
    this.held = this.held.filter((other) => other !== held)
    this.held.splice(to, 0, held)
    this.save()
  }

  /** Closes one; the next in the list takes its place on screen, or the one before when it was the last. */
  async close(root: string): Promise<void> {
    const at = this.held.findIndex((held) => held.root === root)
    if (at < 0) return
    const held = this.held[at]!
    this.held = this.held.filter((other) => other !== held)
    if (this.active === root) this.active = (this.held[at] ?? this.held[at - 1])?.root ?? null
    this.save()
    await this.release(held, 'stop')
    // The user ended them here: nothing of it starts by itself when the folder is opened again.
    live_runs.set(root, [])
  }

  /** Lets go of all of them when Cosmo ends. They stay in the list of the next start. */
  async releaseAll(how: 'stop' | 'leave'): Promise<void> {
    await Promise.all(this.held.splice(0).map((held) => this.release(held, how)))
  }

  private async release(held: Held, how: 'stop' | 'leave'): Promise<void> {
    for (const resident of this.residents.toReversed()) await resident.close(held.root, how).catch((e: unknown) => logWarn(`closing ${held.root}: ${reason(e)}`))
    held.watcher.close()
    held.ws.events.removeAllListeners()
    held.lock.release()
  }

  private save(): void {
    this.emit('change')
    this.prefs.set({ open_workspaces: this.held.map(({ root }) => root), active_workspace: this.active })
  }

  list(): WorkspaceList {
    const isOpen = (folder: string): boolean => this.held.some(({ root }) => samePath(root, folder))
    return {
      open: this.held.map(({ ws, root }): WorkspaceInfo => ({ root, name: ws.name(), git: ws.isGit(), trusted: workspace_trust.isTrusted(root) })),
      active: this.active,
      recent: this.settings.get().recent.filter((folder) => !isOpen(folder) && fs.existsSync(folder)).map(asFolder)
    }
  }

  /** Projects the user's agents worked in and Cosmo has not opened: something to begin with, as long as few were opened here. */
  async workedIn(): Promise<RecentFolder[]> {
    const known = [...this.settings.get().recent, ...this.held.map(({ root }) => root)].map(canonical)
    const room = FOLDERS_SHOWN - known.length
    if (room <= 0) return []
    const found = await workedIn(Roots.user(), FOLDERS_SHOWN)
    return found.filter((folder) => !known.some((one) => samePath(one, folder))).slice(0, room).map(asFolder)
  }

  /** What trusting `root` would change; null when it is trusted, or nothing depends on it. */
  async trustQuestion(root: string): Promise<TrustQuestion | null> {
    const { ws } = this.get(root)
    if (workspace_trust.isTrusted(root)) return null
    const code = ws.repoCode()
    const git = ws.isGit() || (await isMultiRepo(root))
    const agents = this.settings.get().trust_workspaces
    if (code.setup.length + code.archive.length + code.hooks.length === 0 && !git && !agents) return null
    return { root, name: ws.name(), shown: home.short(root), code, git, agents, resumes: live_runs.get(root).length }
  }
}
