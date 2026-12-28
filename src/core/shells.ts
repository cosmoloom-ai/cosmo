import fs from 'node:fs'
import path from 'node:path'
import { tf } from './i18n'
import { newId } from './model'
import { type Axis, Pane, paneSession, sessionPane } from './panes'
import * as projectEnv from './project_env'
import type { Env } from './providers/types'
import * as remote from './remote'
import { ShellAgents } from './shell_agents'
import { type Command, defaultShell, shellCommand } from './shells/command'
import { Layout, Layouts, type Spot, type TabLook } from './shells/layouts'
import * as screens from './shells/screens'
import { Shell, ShellEntry } from './shells/shell'
import { logWarn, rollingSnapshot, type Store } from './store'
import * as term from './term'
import type { TermSession } from './term'
import * as termSettings from './term_settings'
import type { ShellChoice } from './term_settings'
import { mapLimit } from './util/async'
import { Emitter } from './util/emitter'
import { list } from './util/fields'
import { reason } from './util/paths'

export { type Command, defaultShell, shellChoices, shellCommand } from './shells/command'
export { isElevated, relaunchElevated } from './shells/elevated'
export type { Layout, Spot, TabLook } from './shells/layouts'
export { importLoginShellPath } from './shells/login_path'
export { setHistory } from './shells/screens'
export { Shell, ShellEntry } from './shells/shell'

const FILE = 'runs/terminals.json'
const LAYOUT_FILE = 'runs/terminal-panes.json'

/** Shells of a workspace started side by side. */
const AT_ONCE = 4
/** A shell that is lost sooner than this after its start is not started again. */
const LOST_TOO_SOON_MS = 5_000

/** What a terminal runs in place of the user's shell. */
export interface Program {
  command: Command
  /** Added to the variables every terminal gets. */
  env?: Env
  /** What the terminal is called. */
  name?: string
}

export interface ShellsEvents {
  /** This terminal came, or its shell, name or error changed. */
  change: string
  /** A terminal is gone; `next` has its place in the split. */
  closed: { id: string; next: string | null }
  /** Terminals were split, moved or resized. */
  layouts: void
}

/** Terminals that were closed and may come back: their shells still run. */
export interface Aside {
  /** Their ids, with those of sessions that were shown between them. */
  ids: string[]
  shells: Shell[]
  /** Their tab as it was, and its place in the list. */
  layout: Layout
  at: number
}

/** Starts under way in all workspaces: each is about to be a running terminal. */
let starting = 0

/** Throws when no shell may start in `cwd`: it is gone, or as many terminals run as the settings allow. */
function checkStart(cwd: string): void {
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${cwd} is missing`)
  const limit = termSettings.TerminalSettings.terminalLimit(termSettings.get())
  if (term.liveCount() + starting >= limit) throw new Error(tf('term.limit_reached', { n: limit }))
}

/** How shells are started. */
interface Start {
  /** Look first whether the background core still runs them. */
  attach?: boolean
  /** While the workspace is in the background, those it does not run wait until somebody needs them. */
  wait?: boolean
  /** Instead of the user's shell. */
  program?: Program | null
  /** Shown above the new shell, instead of the saved screen. */
  screen?: Buffer | null
}

/**
 * The plain terminals of a workspace, beside the agent sessions: the user's shell in the workspace or one of its worktrees, or
 * another program. A shell that exits closes its terminal; closing a terminal ends the shell and all it started.
 *
 * A terminal is there at once and its shell comes a moment later: secrets are looked up, the background core may have to start.
 * What is typed meanwhile waits for it. With the background core on, shells go on without the window, and the next start finds
 * them; a terminal whose shell is gone comes back with a new one in the same folder.
 */
export class Shells extends Emitter<ShellsEvents> {
  /** Agents the user started by hand in these terminals. */
  readonly agents = new ShellAgents()
  private readonly shells: Shell[]
  private readonly splits: Layouts
  private readonly unfollow = new Map<string, () => void>()
  /** Set when the workspace closes; `keep`: shells in the background core go on. */
  private closed: { keep: boolean } | null = null

  private constructor(
    private readonly store: Store,
    private background: boolean,
    /** The folder of the workspace; null: these terminals belong to none. */
    private readonly workspace: string | null = path.dirname(store.root())
  ) {
    super()
    const entries = store.readJson(FILE, (raw) => list(raw, ShellEntry.from)).filter((entry) => entry !== null)
    this.shells = [...new Map(entries.map((entry) => [entry.id, new Shell(entry)])).values()]
    const layouts = store.readJson(LAYOUT_FILE, (raw) => list(raw, Layout.from)).filter((pane) => pane !== null)
    this.splits = new Layouts(layouts, this.shells.map((shell) => shell.id))
    void this.start(this.shells, { attach: true, wait: true })
  }

  /** The saved terminals of a workspace that is shown: all their shells start. */
  static restore(store: Store): Shells {
    return new Shells(store, false)
  }

  /** The saved terminals of a workspace in the background: shells that still run are found again, the others start when needed. */
  static restoreWaiting(store: Store): Shells {
    return new Shells(store, true)
  }

  /** Terminals that belong to no workspace, kept in `store`; their shells start when needed. */
  static restoreFree(store: Store): Shells {
    return new Shells(store, true, null)
  }

  // What there is.

  list(): readonly Shell[] {
    return this.shells
  }

  get(id: string): Shell | null {
    return this.shells.find((shell) => shell.id === id) ?? null
  }

  /** The terminal's shell runs or will. */
  live(id: string): boolean {
    const status = this.get(id)?.status
    return status !== undefined && status !== 'failed'
  }

  /** In the order the sidebar lists them. */
  layouts(): readonly Layout[] {
    return this.splits.all()
  }

  /** The layout a terminal is in. */
  layout(id: string): Layout | null {
    return this.splits.of(id)
  }

  // Opening and closing.

  /** A new terminal with the user's shell; returns its id. Throws when none may start in `cwd`. */
  open(cwd: string): string {
    return this.add(cwd, null, false, null)
  }

  /** A terminal of a program: it is not saved and goes when that ends. */
  openProgram(cwd: string, program: Program, spot: Spot | null): string {
    return this.add(cwd, program, true, spot)
  }

  /** A new terminal with another of the shells to choose from. */
  openShell(cwd: string, shell: ShellChoice): string {
    return this.add(cwd, { command: shellCommand(termSettings.get(), shell) }, false, null)
  }

  /** A new terminal beside `id`, in the same folder. */
  split(id: string, axis: Axis): string {
    return this.splitIn(id, axis, null, null)
  }

  /** A new terminal beside `id` in `cwd`; with a `command` it is not saved and goes when that ends. */
  splitIn(id: string, axis: Axis, cwd: string | null, command: Command | null): string {
    const beside = this.get(id)
    if (!beside) throw new Error(`no terminal ${id}`)
    return this.add(cwd ?? beside.entry.cwd, command && { command }, command !== null, { beside: id, axis, before: false })
  }

  private add(cwd: string, program: Program | null, temp: boolean, spot: Spot | null): string {
    checkStart(cwd)
    const shell = new Shell({ id: newId('term'), n: this.freeNumber(), cwd, ...(program?.name && { name: program.name }) }, temp)
    this.shells.push(shell)
    if (spot) this.splits.split(shell.id, spot)
    else this.splits.add(shell.id)
    this.save()
    void this.start([shell], { program, screen: null })
    this.emit('layouts')
    return shell.id
  }

  private freeNumber(): number {
    const taken = new Set(this.shells.map((shell) => shell.entry.n))
    let n = 1
    while (taken.has(n)) n++
    return n
  }

  /** Close a terminal: its shell and all it started end. */
  close(id: string): void {
    const shell = this.get(id)
    if (!shell) return void this.hideSession(id)
    // One that still starts ends when it comes.
    this.remove(shell)
  }

  private hideSession(id: string): void {
    if (paneSession(id) === null || !this.layout(id)) return
    const next = this.splits.remove(id)
    this.save()
    this.emit('closed', { id, next })
    this.emit('layouts')
  }

  /** Close a tab, or some terminals of it, so that `bringBack` can undo it: their shells go on until `letGo`. */
  setAside(ids: readonly string[]): Aside | null {
    const layout = ids.map((id) => this.layout(id)).find((found) => found !== null)
    if (!layout) return null
    const aside: Aside = { ids: [], shells: [], layout: structuredClone(layout), at: this.splits.all().indexOf(layout) }
    for (const id of Pane.terminals(aside.layout).filter((id) => ids.includes(id))) {
      const shell = this.get(id)
      // Nothing to lose: it ran one program for one look, or has done nothing yet.
      const ends = shell !== null && (shell.temp || shell.status === 'starting')
      if (!ends) aside.ids.push(id)
      if (!shell || ends) this.close(id)
      else {
        this.leave(shell)
        aside.shells.push(shell)
      }
    }
    return aside.ids.length > 0 ? aside : null
  }

  /** The terminals of `setAside` are back, in their places, but for those whose shell ended meanwhile. */
  bringBack({ ids, shells, layout, at }: Aside): void {
    this.shells.push(...shells)
    this.splits.restore(layout, ids, at)
    this.save()
    for (const shell of shells) if (shell.session) this.follow(shell, shell.session)
    if (!this.background) this.startWaiting(shells)
    this.emit('layouts')
  }

  /** Terminals set aside end for good. */
  letGo({ shells }: Aside): void {
    for (const shell of shells) {
      shell.session?.forget()
      screens.forget(this.store, shell.id)
    }
  }

  private remove(shell: Shell): void {
    shell.session?.forget()
    this.leave(shell)
    screens.forget(this.store, shell.id)
  }

  /** Take a terminal off the list, whatever its shell does. */
  private leave(shell: Shell): void {
    this.shells.splice(this.shells.indexOf(shell), 1)
    this.unfollow.get(shell.id)?.()
    const next = this.splits.remove(shell.id)
    this.save()
    this.emit('closed', { id: shell.id, next })
    this.emit('layouts')
  }

  /** Name a terminal; nothing or an empty name takes it away. */
  rename(id: string, name: string | null): void {
    const shell = this.get(id)
    if (!shell) return
    const wanted = name?.trim()
    if (wanted) shell.entry.name = wanted
    else delete shell.entry.name
    this.save()
    this.emit('change', id)
  }

  // Splits.

  /** Show an agent's session between the terminals, or find it there; returns the id of its pane. It has no shell of ours. */
  showSession(run: string, spot: Spot | null): string {
    const id = sessionPane(run)
    if (this.layout(id)) return id
    if (spot) this.splits.split(id, spot)
    else this.splits.add(id)
    this.arranged(true)
    return id
  }

  /** Name, colour or pin the tab a terminal is in. */
  dress(id: string, look: { [Key in keyof TabLook]: TabLook[Key] | null }): boolean {
    return this.arranged(this.splits.dress(id, look))
  }

  /** Put the tab a terminal is in at place `to` of the list. */
  moveTo(id: string, to: number): boolean {
    return this.arranged(this.splits.put(id, to))
  }

  /** Change the layout of a terminal (a divider was dragged); `edit` says whether it did. */
  editLayout(id: string, edit: (layout: Pane) => boolean): boolean {
    const layout = this.layout(id)
    return this.arranged(layout !== null && edit(layout))
  }

  /** Move the layout that holds `id` by `by` places in the list, round and round. */
  moveLayout(id: string, by: number): boolean {
    return this.arranged(this.splits.shift(id, by))
  }

  /** Move a terminal, with its shell, beside another, or (null) into a layout of its own. */
  movePane(id: string, to: Spot | null): boolean {
    return this.arranged(this.splits.move(id, to))
  }

  private arranged(moved: boolean): boolean {
    if (moved) {
      this.save()
      this.emit('layouts')
    }
    return moved
  }

  /** Hand a terminal with its running shell over to another workspace (`adopt`). Not while it starts, nor one that is not saved. */
  take(id: string): Shell | null {
    const shell = this.get(id)
    if (!shell || shell.temp || shell.status === 'starting' || shell.status === 'waiting') return null
    this.leave(shell)
    screens.forget(this.store, id)
    return shell
  }

  adopt(shell: Shell): void {
    shell.entry.n = this.freeNumber()
    this.shells.push(shell)
    this.splits.add(shell.id)
    this.save()
    if (shell.session) this.follow(shell, shell.session)
    this.emit('layouts')
  }

  // Typing.

  /** Type into a terminal, now or once its shell runs. This and the next three: false when it has no shell. */
  input(id: string, typed: Uint8Array | string): boolean {
    return this.with(id, (session) => session.input(typed))
  }

  /** Paste, in brackets when the program asked for that. */
  paste(id: string, text: string): boolean {
    return this.with(id, (session) => session.paste(text))
  }

  /** Paste a message, then press Enter. */
  sendMessage(id: string, text: string): boolean {
    return this.with(id, (session) => session.sendMessage(text))
  }

  /** Run a command line, or only type it (`enter` false); in a shell that starts, once its prompt is there. */
  runLine(id: string, line: string, enter = true): boolean {
    return this.with(id, (session) => session.input(enter ? `${line}\r` : line), true)
  }

  /** Do something with the program of a terminal: now, or once its shell runs (`at_prompt`: and waits for a command). */
  with(id: string, use: (session: TermSession) => void, at_prompt = false): boolean {
    const did = this.get(id)?.with(use, at_prompt) ?? false
    this.wake(id)
    return did
  }

  // Starting.

  /** Somebody needs the shell of this terminal: it does not wait. */
  wake(id: string): void {
    const shell = this.get(id)
    if (!shell) return
    shell.wanted = true
    this.startWaiting([shell])
  }

  /** The user tries again with a terminal whose shell did not start. */
  retry(id: string): void {
    const shell = this.get(id)
    if (shell?.status !== 'failed') return
    shell.restart()
    void this.start([shell], { attach: true })
    this.emit('change', id)
  }

  /** The workspace is shown: every shell that waits starts. */
  wakeAll(): void {
    this.background = false
    this.startWaiting(this.shells)
  }

  private startWaiting(shells: readonly Shell[]): void {
    const waiting = shells.filter((shell) => shell.status === 'waiting')
    for (const shell of waiting) shell.restart()
    void this.start(waiting, { attach: true })
    for (const { id } of waiting) this.emit('change', id)
  }

  private async start(shells: readonly Shell[], how: Start): Promise<void> {
    if (!shells.length) return
    // One listing for all; the variables, whose secrets can take seconds, are worked out once and only when a shell starts.
    const running = new Map((how.attach ? await term.keptSessions().catch(() => []) : []).map((kept) => [kept.key, kept]))
    let env: Promise<Env> | null = null
    const startOne = async (shell: Shell): Promise<void> => {
      const kept = running.get(shell.id)
      const session = kept ? term.attachKeptListed(kept) : null
      if (session) {
        shell.program = kept!.program
        return this.came(shell, session, false)
      }
      if (this.gone(shell)) return
      if (how.wait && this.background && !shell.wanted) {
        shell.status = 'waiting'
        return this.emit('change', shell.id)
      }
      checkStart(shell.entry.cwd)
      starting++
      try {
        env ??= projectEnv.terminalEnv(this.workspace, '')
        const screen = how.screen === undefined ? await screens.load(this.store, shell.id) : how.screen
        const variables = await env
        if (!this.gone(shell)) this.came(shell, await spawn(shell, how.program ?? null, variables, screen), true)
      } finally {
        starting--
      }
    }
    await mapLimit([...shells], AT_ONCE, async (shell) => {
      try {
        await startOne(shell)
      } catch (e) {
        if (this.gone(shell)) return
        shell.fail(reason(e))
        this.emit('change', shell.id)
      }
    })
  }

  private gone(shell: Shell): boolean {
    return this.closed !== null || !this.shells.includes(shell)
  }

  /** The shell of a terminal runs. */
  private came(shell: Shell, session: TermSession, fresh: boolean): void {
    if (this.gone(shell)) {
      // It goes the way the others went.
      if (this.closed?.keep && session.isKept()) return
      session.forget()
      return
    }
    shell.run(session, fresh)
    this.follow(shell, session, fresh)
    this.emit('change', shell.id)
  }

  private follow(shell: Shell, session: TermSession, fresh = false): void {
    const started = fresh ? performance.now() : -Infinity
    const off = session.on('exit', () => this.ended(shell, session, performance.now() - started))
    this.agents.follow(shell, session)
    this.unfollow.set(shell.id, () => {
      off()
      this.agents.leave(shell.id)
      this.unfollow.delete(shell.id)
    })
    if (session.tryWait() !== null) this.ended(shell, session, Infinity)
  }

  private ended(shell: Shell, session: TermSession, age: number): void {
    // Its shell did not exit: the background core went away with it.
    if (!shell.temp && session.lost()) this.startOver(shell, session, age)
    else this.remove(shell)
  }

  private startOver(shell: Shell, session: TermSession, age: number): void {
    this.unfollow.get(shell.id)?.()
    if (age < LOST_TOO_SOON_MS) shell.fail('the background core stopped')
    else {
      const screen = session.snapshot()
      shell.restart()
      void this.start([shell], { screen: screen.length > screens.MAX_BYTES ? null : screen })
    }
    session.forget()
    this.emit('change', shell.id)
  }

  // Closing the workspace.

  /** The app quits or the workspace closes: every shell ends, the list stays. Resolves when they ended and the screens are kept. */
  shutdown(): Promise<void> {
    return this.closeAll(false)
  }

  /** The window closes and the background core stays: its shells go on, the others end. */
  detach(): Promise<void> {
    return this.closeAll(true)
  }

  private async closeAll(keep: boolean): Promise<void> {
    if (this.closed) return
    this.closed = { keep }
    for (const off of [...this.unfollow.values()]) off()
    const work = [screens.clear(this.store)]
    const ending = this.shells.flatMap(({ session }) => (session && !(keep && session.isKept()) ? [session] : []))
    for (const shell of this.shells) work.push(screens.keep(this.store, shell))
    for (const session of ending) work.push(session.kill())
    await Promise.all(work)
    // The background core forgets them: the next start opens a new shell, not the end of this one.
    for (const session of ending) if (session.isKept()) session.forget()
  }

  /** Write the list and the layouts, without the terminals that are not saved. */
  private save(): void {
    const temporary = this.shells.filter((shell) => shell.temp).map((shell) => shell.id)
    try {
      this.store.writeJson(FILE, this.shells.filter((shell) => !shell.temp).map((shell) => shell.entry))
      this.store.writeJson(LAYOUT_FILE, this.splits.without(temporary))
      rollingSnapshot(this.store.path(FILE))
      rollingSnapshot(this.store.path(LAYOUT_FILE))
    } catch (e) {
      logWarn(`the terminals of ${this.store.root()} were not saved: ${reason(e)}`)
    }
  }
}

async function spawn(shell: Shell, program: Program | null, env: Env, screen: Buffer | null): Promise<TermSession> {
  const { id, cwd } = shell.entry
  // In a folder of another machine the shell opens there.
  const [file, args] = program?.command ?? remote.shellCommand(cwd) ?? defaultShell()
  shell.program = file
  const [cols, rows] = term.startSize()
  const own: Env = [...env.map(([name, value]): Env[number] => [name, name === 'COSMO_PANE_ID' ? id : value]), ...(program?.env ?? [])]
  if (shell.temp) return term.TermSession.spawn(file, args, cwd, own, cols, rows)
  return term.spawnKept(id, { kind: 'terminal', cwd }, file, args, cwd, own, cols, rows, screen)
}
