import path from 'node:path'
import { clipboard } from 'electron'
import { Level, type Notice } from '../../core/attention'
import { configDir } from '../../core/config/dir'
import * as home from '../../core/home'
import { Pane, paneSession } from '../../core/panes'
import { placeOf } from '../../core/remote'
import { type Aside, type Program, setHistory, type Shell, Shells, type Spot } from '../../core/shells'
import { Store } from '../../core/store'
import * as term from '../../core/term'
import type { TermSession, ViewMessage } from '../../core/term'
import * as term_settings from '../../core/term_settings'
import type { QuickCommand, ShellChoice } from '../../core/term_settings'
import { Emitter } from '../../core/util/emitter'
import { reasonText } from '../../core/i18n'
import { inside } from '../../core/util/paths'
import { coalesce } from '../../core/util/timing'
import type { Workspace } from '../../core/workspace'
import { FLOATING, readProgress, type TerminalAgent, type TerminalInfo, type TerminalKey, type TerminalList, type TerminalProgress } from '../../shared/terminals'
import type { PrefsFile } from '../prefs_file'
import type { Sessions } from '../sessions'
import type { Settings } from '../settings'
import { STATUS } from '../work'
import type { Resident } from '../workspaces'
import { followColours } from './colours'

interface Events {
  /** Something the window shows around the terminals of this workspace changed. */
  change: { root: string }
  /** The shell of a terminal came or went. */
  shell: TerminalKey
  /** A terminal is gone; `next` has its place in the split. */
  closed: { root: string; id: string; next: string | null }
  /** An agent the user started by hand waits, or ended its turn. */
  notice: { root: string; id: string } & Pick<Notice, 'kind'>
  /** The user looks at another terminal of this workspace; null: at none. */
  look: { root: string; id: string | null }
  /** A program asks for a notification (OSC 9, 99, 777). */
  notification: { root: string; id: string; title: string; body: string }
}

/** What a terminal's program said that the core does not keep. */
interface Heard {
  progress: TerminalProgress | null
  bell: boolean
}
interface Entry {
  shells: Shells
  heard: Map<string, Heard>
  /** Stops listening to a terminal's shell. */
  deaf: Map<string, () => void>
  /** The terminal the user looks at. */
  viewed: string | null
}

/** A closed terminal can come back for this long; its shell goes on meanwhile. */
const UNDO_MS = 12_000
/** Programs change their title many times a second. */
const TITLE_MS = 150

/** The plain terminals of all open workspaces, and the floating ones that belong to none. */
export class Terminals extends Emitter<Events> implements Resident {
  private readonly entries = new Map<string, Entry>()
  private readonly asides = new Map<number, { root: string; aside: Aside; timer: NodeJS.Timeout }>()
  private lastAside = 0
  private focused = true

  constructor(settings: Settings, prefs: PrefsFile, private readonly sessions: Sessions) {
    super()
    const keepHistory = (): void => setHistory(settings.get().terminal_history)
    keepHistory()
    settings.on('change', keepHistory)
    followColours(prefs)
    // What a pane showed is gone when its session is taken off the list.
    sessions.on('change', ({ root }) => this.dropSessions(root))
  }

  // ---- workspaces -----------------------------------------------------------------

  async open(ws: Workspace): Promise<void> {
    this.enter(ws.root, Shells.restoreWaiting(ws.store))
    this.dropSessions(ws.root)
  }

  async close(root: string, how: 'stop' | 'leave'): Promise<void> {
    for (const [undo, { root: of }] of this.asides) if (of === root) this.letGo(undo)
    const entry = this.entries.get(root)
    if (!entry) return
    this.entries.delete(root)
    for (const stop of entry.deaf.values()) stop()
    await (how === 'leave' ? entry.shells.detach() : entry.shells.shutdown())
  }

  /** The floating terminals, once the background core can be reached. */
  openFloating(): void {
    if (!this.entries.has(FLOATING)) this.enter(FLOATING, Shells.restoreFree(new Store(path.join(configDir(), 'floating'))))
  }

  private enter(root: string, shells: Shells): void {
    const entry: Entry = { shells, heard: new Map(), deaf: new Map(), viewed: null }
    this.entries.set(root, entry)
    const changed = (): void => this.emit('change', { root })
    const listen = (id: string): void => {
      this.listen(root, entry, id)
      this.emit('shell', { root, id })
      changed()
    }
    shells.on('change', listen)
    shells.on('layouts', () => {
      // One that came back has the shell it had.
      for (const { id } of shells.list()) if (!entry.deaf.has(id)) this.listen(root, entry, id)
      changed()
    })
    shells.on('closed', ({ id, next }) => {
      entry.deaf.get(id)?.()
      entry.heard.delete(id)
      this.emit('closed', { root, id, next })
    })
    shells.agents.on('change', changed)
    shells.agents.on('notice', ({ run_id, kind }) => this.emit('notice', { root, id: run_id, kind }))
  }

  /** Hears what the shell a terminal has now says about itself. */
  private listen(root: string, entry: Entry, id: string): void {
    entry.deaf.get(id)?.()
    const session = entry.shells.get(id)?.session
    if (!session) return
    const heard: Heard = { progress: null, bell: false }
    entry.heard.set(id, heard)
    const changed = coalesce(() => this.emit('change', { root }), 0, TITLE_MS)
    const stops = [
      session.on('title', changed),
      session.on('cwd', changed),
      session.on('progress', (raw) => {
        heard.progress = readProgress(raw)
        changed()
      }),
      session.on('bell', () => {
        if (heard.bell || this.isOnScreen(root, id)) return
        heard.bell = true
        changed()
      }),
      session.on('notification', ({ title, body }) => {
        if (!this.isOnScreen(root, id)) this.emit('notification', { root, id, title, body })
      }),
      session.on('clipboard', ({ target, text }) => {
        // The primary selection exists on Linux only.
        const board = target === 'primary' ? (clipboard.selection as typeof clipboard | undefined) : clipboard
        if (term_settings.get().clipboard_write) void board?.writeText(text)
      })
    ]
    entry.deaf.set(id, () => {
      entry.deaf.delete(id)
      changed.cancel()
      for (const stop of stops) stop()
    })
  }

  private dropSessions(root: string): void {
    const shells = this.entries.get(root)?.shells
    for (const id of shells?.layouts().flatMap(Pane.terminals) ?? []) {
      const run = paneSession(id)
      if (run !== null && !this.sessions.run(root, run)) shells!.close(id)
    }
  }

  // ---- what there is --------------------------------------------------------------

  private entry(root: string): Entry {
    if (root === FLOATING) this.openFloating()
    const entry = this.entries.get(root)
    if (!entry) throw new Error(`${root} is not open`)
    return entry
  }

  /** The terminals of an open workspace. Throws when it is not open. */
  of(root: string): Shells {
    return this.entry(root).shells
  }

  /** The program in a terminal, or a session's agent; null while there is none. */
  session({ root, id }: TerminalKey): TermSession | null {
    const run = paneSession(id)
    return run === null ? (this.of(root).get(id)?.session ?? null) : this.sessions.of(root).terminal(run)
  }

  /** The folder a terminal is in now. */
  folder({ root, id }: TerminalKey): string {
    const run = paneSession(id)
    const started = run === null ? this.of(root).get(id)?.entry.cwd : this.sessions.run(root, run)?.cwd
    return this.session({ root, id })?.pwd() ?? (started || root || home.dir())
  }

  /** The folders of all terminals: somebody works there. */
  folders(root: string): string[] {
    return this.of(root).list().map(({ id }) => this.folder({ root, id }))
  }

  list(root: string): TerminalList {
    const { shells, heard } = this.entry(root)
    return { tabs: shells.layouts(), terminals: shells.list().map((shell) => this.describe(root, shells, shell, heard.get(shell.id))) }
  }

  private describe(root: string, shells: Shells, { entry: { id, n, name, cwd: started }, status, session, error, temp }: Shell, heard: Heard | undefined): TerminalInfo {
    const cwd = session?.pwd() ?? started
    const under = root === FLOATING ? null : inside(cwd, root) ? path.relative(root, cwd) : path.basename(cwd)
    return {
      id, n, name: name ?? null, title: session?.title().trim() ?? '', cwd, folder: home.short(cwd), place: under || null, status, error: error && reasonText(error), temp,
      agent: agentIn(shells, id), progress: heard?.progress ?? null, bell: heard?.bell ?? false
    }
  }

  // ---- opening and closing --------------------------------------------------------

  /** A new terminal, in a tab of its own or beside another; its id. */
  create(root: string, { folder = null, shell = null, beside = null }: { folder?: string | null; shell?: ShellChoice | null; beside?: Spot | null }): string {
    const { shells } = this.entry(root)
    const settings = term_settings.get()
    const own = root === FLOATING ? term_settings.expandHome(settings.floating_cwd.trim() || '~') : root
    const cwd = folder ?? term_settings.TerminalSettings.startDir(settings, beside ? this.folder({ root, id: beside.beside }) : own, own)
    // On another machine it is that machine's own shell.
    const id = shell && !placeOf(cwd) ? shells.openShell(cwd, shell) : shells.open(cwd)
    if (beside) shells.movePane(id, beside)
    return id
  }

  /** A program in a terminal of its own, which goes when it ends. */
  run(root: string, cwd: string, program: Program, beside: Spot | null): string {
    return this.of(root).openProgram(cwd, program, beside)
  }

  /** Types a saved command into a terminal, or into a new one; the terminal's id. */
  quick(root: string, { command, enter }: QuickCommand, into: string | null): string {
    const id = into ?? this.create(root, {})
    if (paneSession(id) === null) this.of(root).runLine(id, command, enter)
    else this.session({ root, id })?.input(command + (enter ? '\r' : ''))
    return id
  }

  /** Closes terminals of one tab. With what comes back they can be had again for a while; null: there is nothing to have again. */
  setAside(root: string, ids: readonly string[]): number | null {
    const aside = this.of(root).setAside(ids)
    if (!aside) return null
    const undo = ++this.lastAside
    this.asides.set(undo, { root, aside, timer: setTimeout(() => this.letGo(undo), UNDO_MS) })
    return undo
  }

  /** Brings closed terminals back, with what runs in them. False: they are gone. */
  bringBack(undo: number): boolean {
    const held = this.asides.get(undo)
    if (!held) return false
    clearTimeout(held.timer)
    this.asides.delete(undo)
    this.of(held.root).bringBack(held.aside)
    return true
  }

  private letGo(undo: number): void {
    const held = this.asides.get(undo)
    if (!held) return
    clearTimeout(held.timer)
    this.asides.delete(undo)
    this.entries.get(held.root)?.shells.letGo(held.aside)
  }

  /** Hands a terminal with its shell over to another open workspace. */
  moveToWorkspace({ root, id }: TerminalKey, to: string): boolean {
    const target = this.of(to)
    const shell = this.of(root).take(id)
    if (shell) target.adopt(shell)
    return shell !== null
  }

  // ---- looking at them ------------------------------------------------------------

  /** Shows a terminal: its screen, what comes, and the screen of the next shell when this one is replaced. */
  follow(key: TerminalKey, send: (message: ViewMessage) => void): { ack(seq: number): void; stop(): void } {
    const run = paneSession(key.id)
    let session: TermSession | null = null
    let viewer: term.Viewer | null = null
    const attach = (): void => {
      const now = this.entries.has(key.root) ? this.session(key) : null
      if (now === session) return
      viewer?.detach()
      session = now
      viewer = now?.attach(send) ?? null
    }
    const mine = (changed: TerminalKey): void => {
      if (changed.root === key.root && changed.id === (run ?? key.id)) attach()
    }
    const stop = run === null ? this.on('shell', mine) : this.sessions.on('run', mine)
    if (run === null) this.of(key.root).wake(key.id)
    attach()
    return {
      ack: (seq) => viewer?.ack(seq),
      stop: () => {
        stop()
        viewer?.detach()
      }
    }
  }

  /** The terminal the user looks at in a workspace; null when it is none of these. */
  look(root: string, id: string | null): void {
    const entry = this.entries.get(root)
    if (!entry) return
    entry.viewed = id
    entry.shells.agents.setViewing(id, this.focused)
    this.quiet(root, entry)
    this.emit('look', { root, id })
  }

  setFocused(focused: boolean): void {
    this.focused = focused
    for (const [root, entry] of this.entries) {
      entry.shells.agents.setViewing(entry.viewed, focused)
      this.quiet(root, entry)
    }
  }

  private quiet(root: string, { viewed, heard }: Entry): void {
    const bell = viewed && this.focused ? heard.get(viewed) : undefined
    if (!bell?.bell) return
    bell.bell = false
    this.emit('change', { root })
  }

  isOnScreen(root: string, id: string): boolean {
    return this.focused && this.entries.get(root)?.viewed === id
  }
}

function agentIn(shells: Shells, id: string): TerminalAgent | null {
  const agent = shells.agents.get(id)
  if (!agent) return null
  return { kind: agent.kind, label: agent.label, status: STATUS[Level.ofState(agent.state, shells.agents.isUnseen(id))], message: agent.message }
}
