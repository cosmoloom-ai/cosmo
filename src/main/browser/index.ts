import fs from 'node:fs'
import path from 'node:path'
import type { BrowserWindow, WebContents } from 'electron'
import { serversAt } from '../../core/browser/servers'
import { pageFile, startCommands } from '../../core/browser/start'
import { attribute, listeners } from '../../core/ports'
import { logWarn, readJson, writeJson } from '../../core/store'
import * as termSettings from '../../core/term_settings'
import { fields } from '../../core/util/fields'
import { coalesce } from '../../core/util/timing'
import { reason } from '../../core/util/paths'
import type { Workspace } from '../../core/workspace'
import { list } from '../../core/worktrees'
import type { BrowserKey, Rect, Starts } from '../../shared/browser'
import type { App } from '../app'
import { sendCommand } from '../ipc/server'
import { openOutside } from '../windows'
import type { Resident } from '../workspaces'
import { text } from '../text'
import { AgentUse } from './agent'
import { PageKeys } from './keys'
import { showPageMenu } from './menu'
import { type Saved, TaskBrowser } from './task_browser'

/** A browser nobody has looked at or used for this long gives its memory back; its address stays. */
const SLEEP_MS = Number(process.env.COSMO_TEST && process.env.COSMO_BROWSER_SLEEP_MS) || 10 * 60_000
const FILE = 'browser.json'

interface Room {
  browsers: Map<string, TaskBrowser>
  file: string
  saved: Record<string, Saved>
  save: ReturnType<typeof coalesce>
}

/** The browsers of the tasks: one for each worktree, made when it is first needed. A window shows one of them. */
export class Browsers implements Resident {
  private readonly rooms = new Map<string, Room>()
  private readonly uses = new Map<TaskBrowser, AgentUse>()
  private readonly shown = new Map<BrowserWindow, TaskBrowser>()
  private readonly followed = new WeakSet<BrowserWindow>()
  private clock: NodeJS.Timeout | null = null
  private readonly keys: PageKeys

  constructor(private readonly app: App) {
    this.keys = new PageKeys(app.keys)
    app.sessions.on('run', ({ root, id }) => {
      if (app.sessions.run(root, id)?.state === 'working') return
      for (const browser of this.rooms.get(root)?.browsers.values() ?? []) this.uses.get(browser)?.ended(id)
    })
  }

  /** A window that is loaded again, put away or closed has no place for a page. */
  private follow(window: BrowserWindow): void {
    if (this.followed.has(window)) return
    this.followed.add(window)
    window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => isMainFrame && !isSameDocument && this.hide(window))
    window.on('minimize', () => this.shown.get(window)?.setAway(true))
    window.on('restore', () => this.shown.get(window)?.setAway(false))
    window.once('closed', () => {
      this.shown.delete(window)
      for (const { browsers } of this.rooms.values()) for (const browser of browsers.values()) browser.lose(window)
    })
  }

  // ---- a resident of the workspace ----------------------------------------------------

  async open(ws: Workspace): Promise<void> {
    const file = path.join(ws.store.runsDir(), FILE)
    const room: Room = { browsers: new Map(), file, saved: {}, save: coalesce(() => this.write(room), 400, 2000) }
    try {
      room.saved = readJson(file, (raw) => fields(raw) as unknown as Record<string, Saved>)
    } catch (e) {
      logWarn(`${file}: ${reason(e)}`)
    }
    this.rooms.set(ws.root, room)
  }

  async close(root: string): Promise<void> {
    const room = this.rooms.get(root)
    if (!room) return
    room.save.flush()
    this.rooms.delete(root)
    for (const browser of room.browsers.values()) this.end(browser)
  }

  private write(room: Room): void {
    for (const [cwd, browser] of room.browsers) {
      const { saved } = browser
      if (saved) room.saved[cwd] = saved
      else delete room.saved[cwd]
    }
    // A worktree that is gone needs no browser.
    room.saved = Object.fromEntries(Object.entries(room.saved).filter(([cwd]) => fs.existsSync(cwd)))
    writeJson(room.file, room.saved)
  }

  // ---- one of them ------------------------------------------------------------------

  /** The browser of a worktree. It costs nothing before a page is opened in it. */
  of(key: BrowserKey): TaskBrowser {
    const room = this.rooms.get(key.root)
    if (!room) throw new Error(`${key.root} is not open`)
    const known = room.browsers.get(key.cwd)
    if (known) return known
    const { app } = this
    const browser = new TaskBrowser(key, {
      window: () => app.window.current,
      find: (contents) => this.find(contents),
      openOutside,
      saved: (file) => app.messages.tell({ title: text('browser.downloaded', { name: path.basename(file) }), tone: 'ok' }),
      born: (_browser, _tab, contents) => this.born(browser, contents)
    }, (run) => this.filesDir(key.root, run))
    room.browsers.set(key.cwd, browser)
    const saved = room.saved[key.cwd]
    if (saved) browser.recall(saved)
    browser.on('save', room.save)
    this.uses.set(browser, new AgentUse(browser, () => this.starts(key), (run) => this.filesDir(key.root, run)))
    return browser
  }

  /** What agents do in it. */
  useOf(key: BrowserKey): AgentUse {
    return this.uses.get(this.of(key))!
  }

  private filesDir = (root: string, run: string): string => path.join(this.app.workspaces.get(root).ws.store.runsDir(), `${run}.files`)

  private find(contents: WebContents) {
    for (const { browsers } of this.rooms.values()) {
      for (const browser of browsers.values()) {
        const page = browser.guarded(contents)
        if (page) return page
      }
    }
    return null
  }

  private born(browser: TaskBrowser, contents: WebContents): void {
    this.watch()
    contents.on('before-input-event', (event, input) => {
      const window = browser.window()
      if (input.type === 'keyDown' && input.key === 'Escape' && browser.state.pointing) {
        event.preventDefault()
        void browser.point(false)
      } else if (window && this.keys.take(input, window.webContents)) event.preventDefault()
    })
    contents.on('context-menu', (_, params) => showPageMenu(browser, contents, params, openOutside))
    contents.on('zoom-changed', (_, direction) => browser.zoomBy(direction === 'in' ? 1 : -1))
    // Menus of the window close when one presses beside them, but it does not see a press in the page.
    contents.on('focus', () => {
      const window = browser.window()
      if (window) sendCommand(window.webContents, 'browser.focused')
    })
  }

  // ---- on screen -----------------------------------------------------------------------

  /**
   * Puts a browser at its place in a window; false: another window has it on screen, and `takes` was not said. `cut`: so much of its lower end
   * is left free, or all of it.
   */
  place(window: BrowserWindow, key: BrowserKey, rect: Rect, cut: number | 'all', takes = false): boolean {
    const browser = this.of(key)
    const other = [...this.shown].find(([one, shown]) => shown === browser && one !== window)?.[0]
    if (other && !takes) return false
    if (other) this.shown.delete(other)
    this.follow(window)
    if (this.shown.get(window) !== browser) this.hide(window)
    this.shown.set(window, browser)
    browser.putAt(rect, cut, window)
    return true
  }

  /** Takes a browser off a window; the keyboard goes back to the window. */
  hide(window: BrowserWindow, key?: BrowserKey): void {
    const shown = this.shown.get(window)
    if (!shown || (key && (shown.key.root !== key.root || shown.key.cwd !== key.cwd))) return
    const hadKeys = shown.active?.contents?.isFocused() ?? false
    shown.putAt(null)
    this.shown.delete(window)
    if (hadKeys) window.webContents.focus()
  }

  // ---- sleep ------------------------------------------------------------------------------

  /** The clock runs only while a page is awake. */
  private watch(): void {
    this.clock ??= setInterval(() => {
      const awake = [...this.rooms.values()].flatMap(({ browsers }) => [...browsers.values()]).filter(({ isAwake }) => isAwake)
      for (const browser of awake) if (browser.isIdle && performance.now() - browser.used > SLEEP_MS) browser.sleep()
      if (awake.some(({ isAwake }) => isAwake)) return
      clearInterval(this.clock!)
      this.clock = null
    }, Math.min(30_000, SLEEP_MS / 2))
    this.clock.unref()
  }

  private end(browser: TaskBrowser): void {
    for (const [window, shown] of this.shown) if (shown === browser) this.shown.delete(window)
    this.uses.delete(browser)
    browser.close()
  }

  // ---- the task's own page ------------------------------------------------------------------

  /** What the programs of a worktree serve now, and how one is started. Asked only while somebody looks at an empty browser. */
  async starts({ root, cwd }: BrowserKey): Promise<Starts> {
    const { ws } = this.app.workspaces.get(root)
    const [all, trees] = await Promise.all([listeners(), list(root).catch(() => [])])
    const folders = new Set([root, cwd, ...trees.filter(({ prunable }) => !prunable).map(({ path: tree }) => tree)])
    // Cosmo itself may have been started with the folder.
    const mine = attribute(all.filter(({ pid }) => pid !== process.pid), [...folders]).filter(({ owner }) => owner === cwd)
    const own = [...termSettings.projectCommands(ws.store.root()), ...termSettings.get().quick_commands].map(({ command }) => command)
    return { servers: await serversAt(mine), commands: startCommands(cwd, own), file: pageFile(cwd) }
  }

  /** Runs a command in a new terminal of the worktree, to start the server; the terminal's id. */
  start({ root, cwd }: BrowserKey, command: string): string {
    const { terminals } = this.app
    const id = terminals.create(root, { folder: cwd })
    terminals.of(root).runLine(id, command, true)
    return id
  }
}
