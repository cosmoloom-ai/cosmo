import fs from 'node:fs'
import path from 'node:path'
import { type BrowserWindow, screen } from 'electron'
import { configDir } from '../core/config/dir'
import { logWarn, readJson, writeJson } from '../core/store'
import { Emitter } from '../core/util/emitter'
import { bool, fields, list, num, str } from '../core/util/fields'
import { reason } from '../core/util/paths'
import { coalesce } from '../core/util/timing'
import type { Page, Place } from '../shared/page'
import { onScreens, type PopOut, popKey, type Rect } from '../shared/pop_outs'
import type { App } from './app'
import { sendCommand } from './ipc/server'
import { text } from './text'
import { bringToFront, openWindow } from './windows'

/** A page's window as the file has it: also after it was closed, so it comes back where it was. */
interface Saved extends PopOut {
  bounds: Rect | null
  /** It was open when Cosmo ended, or its workspace closed. */
  open: boolean
}

const SIZES: Record<Place, [width: number, height: number]> = { home: [760, 820], task: [820, 860], design: [1180, 820], code: [900, 820], git: [1180, 820], terminals: [1180, 820], browser: [1180, 820] }
const TERMINAL: [number, number] = [820, 560]
/** So wide that the head of the page still fits, in every language. */
const MIN_WIDTHS: Record<Place, number> = { home: 480, task: 640, design: 700, code: 420, git: 700, terminals: 420, browser: 420 }
const [MIN_WIDTH, MIN_HEIGHT] = [420, 320]
/** Places that are kept, those used last. */
const MOST_KEPT = 60
const SAVE_MS = 400

const file = (): string => path.join(configDir(), 'pop-outs.json')

const isSame = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

const readRect = (raw: unknown): Rect | null => {
  if (raw === null || raw === undefined) return null
  const o = fields(raw)
  return { x: num(o.x), y: num(o.y), width: Math.max(MIN_WIDTH, num(o.width)), height: Math.max(MIN_HEIGHT, num(o.height)) }
}
const readSaved = (raw: unknown): Saved[] => list(fields(raw).windows, (one) => {
  const o = fields(one)
  return { root: str(o.root), page: fields(o.page) as unknown as Page, on_top: bool(o.on_top, false), bounds: readRect(o.bounds), open: bool(o.open, false) }
}).filter(({ root, page }) => popKey(root, page) !== null)

/**
 * Pages in windows of their own. Each window shows one page and nothing else; what it leads to opens in the main window. It ends with
 * the main one and with its workspace and comes back with them, where it was; closed by the user, its page is in the main window again.
 */
export class PopOuts extends Emitter<{ change: void }> {
  private readonly windows = new Map<string, { window: BrowserWindow; page: PopOut }>()
  private saved: Saved[] | null = null
  private readonly save = coalesce(() => this.write(), SAVE_MS, SAVE_MS * 5)
  private roots: ReadonlySet<string> = new Set()

  constructor(private readonly app: App) {
    super()
    app.workspaces.on('change', () => this.follow())
    app.window.on('open', () => this.follow())
  }

  list = (): PopOut[] => [...this.windows.values()].map(({ page }) => page)

  /** Opens the page in a window, or brings the one it is in to the front. */
  open(root: string, page: Page, quietly = false): void {
    const key = popKey(root, page)
    if (key === null) throw new Error(text('pop.not_this'))
    const there = this.windows.get(key)
    if (there) return void (quietly || bringToFront(there.window))
    const name = this.app.prefs.get().sidebar.ws_names[root] || this.app.workspaces.get(root).ws.name()
    const known = this.known.find((one) => popKey(one.root, one.page) === key)
    const [width, height] = page.place === 'terminals' && page.shell ? TERMINAL : SIZES[page.place]
    const { look, window_blur: blur } = this.app.prefs.get()
    const window = openWindow({
      view: 'page', root, page, look, blur, quietly, width, height, minWidth: MIN_WIDTHS[page.place], minHeight: MIN_HEIGHT, title: name,
      ...(known?.bounds && onScreens(known.bounds, screen.getAllDisplays().map(({ workArea }) => workArea))), alwaysOnTop: known?.on_top ?? false
    })
    const { id } = window.webContents
    this.windows.set(key, { window, page: { root, page, on_top: known?.on_top ?? false } })
    this.note(key, { bounds: known?.bounds ?? null, open: true })
    // On a scaled screen Windows makes a window a little larger than it was asked to: if that were kept, it would grow with every start.
    let placed = window.getNormalBounds()
    const moved = (): void => {
      if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return
      const bounds = window.getNormalBounds()
      if (isSame(bounds, placed)) return
      placed = bounds
      this.note(this.keyOf(window), { bounds })
    }
    window.on('resize', moved)
    window.on('move', moved)
    window.once('closed', () => this.closed(window, id))
    this.emit('change')
  }

  private closed(window: BrowserWindow, contents: number): void {
    const key = this.keyOf(window)
    const there = key !== null && this.windows.get(key)
    if (!there) return
    this.windows.delete(key)
    this.app.sessions.look(null, contents)
    const { root, page } = there.page
    // With Cosmo and with its workspace it only goes for now.
    if (this.app.quitting.isEnding || !this.app.workspaces.find(root)) return
    this.note(key, { open: false })
    this.emit('change')
    this.app.window.send('page.back', { root, page })
  }

  /** Closes its window: the page is in the main one again. */
  close(root: string, page: Page): void {
    this.windows.get(popKey(root, page) ?? '')?.window.close()
  }

  stayOnTop(root: string, page: Page, on: boolean): void {
    const key = popKey(root, page) ?? ''
    const there = this.windows.get(key)
    if (!there) return
    there.window.setAlwaysOnTop(on)
    there.page = { ...there.page, on_top: on }
    this.note(key, {})
    this.emit('change')
  }

  /** What a window shows has another name now (a file or a diagram was renamed). */
  renamed(root: string, from: Page, to: Page): void {
    const [before, after] = [popKey(root, from), popKey(root, to)]
    const there = this.windows.get(before ?? '')
    if (!there || before === null || after === null || this.windows.has(after)) return
    this.windows.delete(before)
    this.windows.set(after, { window: there.window, page: { ...there.page, page: to } })
    const bounds = this.known.find((one) => popKey(one.root, one.page) === before)?.bounds ?? null
    this.saved = this.known.filter((one) => popKey(one.root, one.page) !== before)
    this.note(after, { bounds, open: true })
    this.emit('change')
  }

  /** Has the window in front run a command, when it is one of these. */
  runInFront(id: string): boolean {
    const front = [...this.windows.values()].find(({ window }) => window.isFocused())
    if (front) sendCommand(front.window.webContents, id)
    return front !== undefined
  }

  /** Windows go with their workspace, and come back with it once the main window is there. */
  private follow(): void {
    if (!this.app.window.current) return
    const roots = new Set(this.app.workspaces.all().map(({ root }) => root))
    for (const { window, page } of [...this.windows.values()]) if (!roots.has(page.root)) window.close()
    const before = this.roots
    this.roots = roots
    for (const { root, page, open } of [...this.known]) if (open && roots.has(root) && !before.has(root)) this.bringBack(root, page)
  }

  private bringBack(root: string, page: Page): void {
    try {
      if (this.isThere(root, page)) this.open(root, page, true)
      else this.note(popKey(root, page), { open: false })
    } catch (e) {
      logWarn(`a window of its own: ${reason(e)}`)
    }
  }

  /** What was deleted meanwhile gets no window that says so. */
  private isThere(root: string, page: Page): boolean {
    if (page.place === 'task') return this.app.sessions.run(root, page.run) !== null
    if (page.place === 'code') return fs.existsSync(path.join(root, page.file!))
    if (page.place === 'terminals' && page.shell) return this.app.terminals.of(root).get(page.shell) !== null
    return true
  }

  // ---- the file ----

  private get known(): Saved[] {
    return (this.saved ??= readJson(file(), readSaved))
  }

  private keyOf(window: BrowserWindow): string | null {
    for (const [key, one] of this.windows) if (one.window === window) return key
    return null
  }

  private note(key: string | null, change: Partial<Pick<Saved, 'bounds' | 'open'>>): void {
    if (key === null) return
    const at = this.known.findIndex((one) => popKey(one.root, one.page) === key)
    const before = this.known[at]
    const now = this.windows.get(key)?.page ?? before
    if (!now) return
    this.saved = [...this.known.filter((_, i) => i !== at), { bounds: before?.bounds ?? null, open: before?.open ?? false, ...now, ...change }].slice(-MOST_KEPT)
    this.save()
  }

  private write(): void {
    if (this.saved) writeJson(file(), { windows: this.saved })
  }

  /** Cosmo ends: what is not saved yet is. */
  end(): void {
    this.save.cancel()
    this.write()
  }
}
