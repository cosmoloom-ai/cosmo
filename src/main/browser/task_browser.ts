import fsp from 'node:fs/promises'
import path from 'node:path'
import type { BrowserWindow, BrowserWindowConstructorOptions, Session, WebContents } from 'electron'
import { readAddress, siteOf } from '../../core/browser/address'
import { marksText } from '../../core/browser/marks'
import { newId } from '../../core/model'
import { sleep } from '../../core/util/async'
import { Emitter } from '../../core/util/emitter'
import { type Acting, type BrowserKey, type BrowserState, type DeedKind, type Mark, type MarksCard, MOST_TABS, type Rect, ZOOMS } from '../../shared/browser'
import { text } from '../text'
import { Asks } from './asks'
import { type Guarded, type Question, sessionOf } from './guard'
import { elementOf, hideHighlight, highlight, pictureOf, startPointing } from './point'
import { FIRST_PLACE, type Look, Tab, type TabHost } from './tab'

/** What a browser needs from the app. */
export interface BrowserHost {
  /** Where a page is that no window shows. */
  window(): BrowserWindow | null
  /** The browser a page belongs to. */
  find(contents: WebContents): Guarded | null
  openOutside(url: string): void
  saved(file: string): void
  /** A page of it exists: its keys and its menu are Cosmo's to see to. */
  born(browser: TaskBrowser, tab: Tab, contents: WebContents): void
}

/** What is kept of a browser when Cosmo ends. */
export interface Saved {
  tabs: { url: string; title: string }[]
  active: number
  look: Look
}

interface Events {
  change: void
  log: void
  /** What is worth keeping changed. */
  save: void
}

const LOOKS: ReadonlySet<DeedKind> = new Set(['look', 'wait', 'picture', 'log'])
const PLAIN: Look = { device: 'full', scheme: 'system', zoom: 100 }
/** A page that comes this long after the user went somewhere is where they went. */
const WENT_MS = 8000
/** What lies over a page is not kept waiting for its picture: a page can be stuck in a script. */
const STILL_MS = 250
/** So long a page that comes on screen still takes the keyboard it was given. */
const AWAITED_MS = 1000

/** The browser of one worktree: its tabs, how they are looked at, what the user marked in them. */
export class TaskBrowser extends Emitter<Events> implements TabHost {
  readonly folder: string
  tabs: Tab[] = []
  active: Tab | null = null
  look: Look = PLAIN
  readonly asks = new Asks(() => this.emit('change'))
  acting: Acting | null = null
  /** Sites the user went to here: an agent may use them, too. */
  readonly sites = new Set<string>()
  marks: Mark[] = []
  private writing: string | null = null
  private stopPointing: (() => void) | null = null
  /** The window that shows it, or did last: the main one, or one of its own that a task was put in. */
  private holder: BrowserWindow | null = null
  /** Its place in the window while it is on screen. */
  private place: Rect | null = null
  private last: Rect = FIRST_PLACE
  private covered = false
  private away = false
  private cut = 0
  private userWent = -Infinity
  /** When the keyboard was to go to a page that was not on screen yet. */
  private awaited = -Infinity
  /** When it was needed last, for going to sleep. */
  used = performance.now()

  constructor(readonly key: BrowserKey, private readonly host: BrowserHost, private readonly filesDir: (run: string) => string) {
    super()
    this.folder = key.cwd
  }

  /** Made with the first page: a task that is only looked at has none. */
  get session(): Session {
    return sessionOf(this.key.root, (contents) => this.host.find(contents))
  }

  get state(): BrowserState {
    const { active, look } = this
    return {
      tabs: this.tabs.map(({ info }) => info), active: active?.id ?? null, url: active?.url ?? '', loading: active?.loading ?? false, ...(active?.history ?? { canBack: false, canForward: false }),
      failure: active?.failure ?? null, ...look, errors: active?.log.errors ?? 0, warnings: active?.log.warnings ?? 0, pointing: this.stopPointing !== null, marks: this.marks,
      writing: this.writing, find: active?.found ?? null, ask: this.asks.current, acting: this.acting, window: this.place && this.holder ? this.holder.id : null
    }
  }

  get saved(): Saved | null {
    const kept = this.tabs.filter(({ url }) => url)
    return kept.length > 0 ? { tabs: kept.map(({ url, title }) => ({ url, title })), active: Math.max(0, kept.indexOf(this.active!)), look: this.look } : null
  }

  recall({ tabs, active, look }: Saved): void {
    for (const { url, title } of tabs) this.add().recall(url, title)
    this.active = this.tabs[active] ?? this.tabs[0] ?? null
    this.look = { ...PLAIN, ...look }
    this.sites.clear()
    for (const { url } of tabs) this.sites.add(siteOf(url))
  }

  // ---- tabs --------------------------------------------------------------------------

  window(): BrowserWindow | null {
    return this.holder && !this.holder.isDestroyed() ? this.holder : this.host.window()
  }

  private moveTo(window: BrowserWindow | null): void {
    if (this.holder === window) return
    this.holder = window
    this.away = window?.isMinimized() ?? false
    for (const tab of this.tabs) tab.join()
  }

  /** The window with it is closed: its pages wait in the main one. */
  lose(window: BrowserWindow): void {
    if (this.holder === window) this.putAt(null, 0, null)
  }

  private add(): Tab {
    const tab = new Tab(this, this.last, this.look)
    tab.on('change', () => {
      this.emit('change')
      this.emit('save')
      if (tab === this.active) this.settle()
    })
    tab.on('log', () => {
      this.emit('log')
      if (tab === this.active) this.emit('change')
    })
    tab.on('page', () => {
      this.asks.drop(tab)
      if (performance.now() - this.userWent < WENT_MS) this.sites.add(siteOf(tab.url))
      if (tab === this.active) this.endPointing()
    })
    tab.on('born', (contents) => {
      contents.on('before-mouse-event', (_, { type }) => type === 'mouseDown' && this.userActs())
      contents.once('destroyed', () => this.tabs.includes(tab) && tab.contents === null && tab.view !== null && this.closeTab(tab.id))
      this.host.born(this, tab, contents)
    })
    this.tabs.push(tab)
    return tab
  }

  private show(tab: Tab | null): void {
    if (this.active === tab) return
    this.endPointing()
    this.active?.rest()
    this.active = tab
    this.used = performance.now()
    if (tab?.url && this.place) tab.wake()
    this.settle()
    this.emit('change')
    this.emit('save')
  }

  /** Goes to an address in the tab on screen. `typed`: as the user wrote it. */
  open(typed: string): void {
    const url = readAddress(typed)
    if (!url) return
    this.userWent = performance.now()
    this.sites.add(siteOf(url))
    this.go(url)
  }

  go(url: string): void {
    const tab = this.active ?? this.add()
    if (this.active !== tab) this.show(tab)
    tab.go(url)
    this.settle()
  }

  newTab(typed: string): void {
    if (this.tabs.length >= MOST_TABS) return
    this.show(this.add())
    this.open(typed)
  }

  openTab(url: string, behind: boolean): void {
    if (this.tabs.length >= MOST_TABS) return
    const tab = this.add()
    tab.go(url)
    if (!behind) this.show(tab)
    this.emit('change')
  }

  adopt(options: BrowserWindowConstructorOptions): WebContents {
    // With too many tabs the new page takes the place of the last one.
    if (this.tabs.length >= MOST_TABS) this.closeTab(this.tabs.at(-1)!.id)
    const tab = this.add()
    const contents = tab.adopt(options)
    this.show(tab)
    return contents
  }

  select(id: string): void {
    const tab = this.tabs.find((one) => one.id === id)
    if (tab) this.show(tab)
  }

  /** To the tab beside the one on screen; after the last comes the first. Not worked out in the window: with quick presses it is one tab behind. */
  step(by: 1 | -1): void {
    const { tabs, active } = this
    if (active) this.show(tabs[(tabs.indexOf(active) + by + tabs.length) % tabs.length]!)
  }

  closeTab(id: string): void {
    const at = this.tabs.findIndex((tab) => tab.id === id)
    if (at < 0) return
    const tab = this.tabs[at]!
    this.tabs = this.tabs.filter((one) => one !== tab)
    if (this.active === tab) this.show(this.tabs[at] ?? this.tabs[at - 1] ?? null)
    this.asks.drop(tab)
    tab.close()
    this.emit('change')
    this.emit('save')
  }

  // ---- how it is looked at -----------------------------------------------------------

  setLook(change: Partial<Look>): void {
    this.look = { ...this.look, ...change }
    this.settle()
    this.emit('change')
    this.emit('save')
  }

  /** One step nearer or farther; 0: as it is. */
  zoomBy(step: -1 | 0 | 1): void {
    const { zoom } = this.look
    const next = step === 0 ? 100 : step > 0 ? ZOOMS.find((one) => one > zoom) : ZOOMS.findLast((one) => one < zoom)
    if (next) this.setLook({ zoom: next })
  }

  // ---- in the window -----------------------------------------------------------------

  get isOnScreen(): boolean {
    return this.place !== null
  }

  /**
   * Its place in the window; null: it is not on screen. `cut`: so much of its lower end is left to what lies there; `all`: it is covered, and a
   * still picture takes its place.
   */
  putAt(place: Rect | null, cut: number | 'all' = 0, window = this.holder): void {
    const shows = place !== null && this.place === null
    const before = this.state.window
    this.moveTo(window)
    if (place === null) this.endPointing()
    this.place = place
    this.covered = cut === 'all'
    this.cut = cut === 'all' ? 0 : cut
    if (place) this.last = place
    this.used = performance.now()
    if (shows && this.active?.url && !this.active.failure) this.active.wake()
    this.settle()
    if (shows && performance.now() - this.awaited < AWAITED_MS) this.active?.contents?.focus()
    if (place) this.awaited = -Infinity
    if (this.state.window !== before) this.emit('change')
  }

  /** The window is put away with it, or comes back. */
  setAway(away: boolean): void {
    this.away = away
    this.settle()
  }

  /** The page as it is now, for the time something lies over it. */
  async still(): Promise<Buffer | null> {
    const { active } = this
    // One that waits for an answer draws nothing.
    if (!active?.contents || active.failure || this.asks.dialogOf(active)) return null
    return Promise.race([this.draw(active), sleep(STILL_MS).then(() => null)]).catch(() => null)
  }
  private async draw({ contents, cdp }: Tab): Promise<Buffer | null> {
    // What is cut off is not in the window's picture of it.
    if (this.cut > 0) return Buffer.from((await cdp!.send<{ data: string }>('Page.captureScreenshot', { format: 'jpeg', quality: 88 })).data, 'base64')
    const picture = await contents!.capturePage()
    return picture.isEmpty() ? null : picture.toJPEG(88)
  }

  settle(): void {
    const { active, place } = this
    if (!active) return
    const visible = place !== null && !this.covered && !this.away && !active.failure && active.url !== ''
    active.hold(this.isUsed)
    active.settle(this.last, this.look, visible ? this.cut : 0, visible ? 'shown' : this.isUsed ? 'aside' : place !== null && this.covered ? 'covered' : 'resting')
  }

  /** The keyboard goes to the page, also when it comes on screen only in a moment. False: there is none to go to. */
  focus(): boolean {
    const { active } = this
    if (!active?.url || active.failure) return false
    if (!this.place) this.awaited = performance.now()
    else if (!this.covered) active.contents?.focus()
    return true
  }

  /** The keyboard goes from the page back to the window. */
  leave(): void {
    this.window()?.webContents.focus()
  }

  /** Whether nothing needs its pages now. */
  get isIdle(): boolean {
    return this.place === null && !this.isUsed && !this.asks.current && !this.tabs.some(({ contents }) => contents?.isDevToolsOpened())
  }
  get isAwake(): boolean {
    return this.tabs.some(({ contents }) => contents !== null)
  }
  sleep(): void {
    for (const tab of this.tabs) tab.sleep()
  }

  // ---- what pages ask ----------------------------------------------------------------

  /** What the guard sees of one of the pages. */
  guarded(contents: WebContents): Guarded | null {
    const tab = this.tabs.find((one) => one.contents === contents)
    if (!tab) return null
    return {
      folder: this.folder, failed: (url, why) => tab.log.request(url, why), saved: (file) => this.host.saved(file),
      asked: (id) => tab.log.asked(id), answered: (id, method, url, result) => tab.log.answered(id, method, url, result),
      ask: async (question: Question) => (await this.asks.put(question, tab)) !== null
    }
  }

  openApp(app: string, url: string): void {
    if (this.asks.current?.kind === 'app') return
    void this.asks.put({ kind: 'app', app, url }, this.active).then((yes) => yes !== null && this.host.openOutside(url))
  }

  async dialog(tab: Tab, question: { dialog: 'alert' | 'confirm' | 'prompt'; text: string; value: string }): Promise<[boolean, string]> {
    const said = await this.asks.put({ kind: 'dialog', ...question, site: siteOf(tab.url) }, tab)
    return [said !== null, said ?? '']
  }

  // ---- pointing at something ------------------------------------------------------------

  async point(on: boolean): Promise<void> {
    if (!on) return this.endPointing()
    const cdp = this.active?.contents ? this.active.cdp : null
    if (this.stopPointing || !cdp) return
    this.stopPointing = await startPointing(cdp, (node) => void this.picked(node))
    this.focus()
    this.emit('change')
  }

  private endPointing(): void {
    if (!this.stopPointing) return
    this.stopPointing()
    this.stopPointing = null
    this.emit('change')
  }

  private async picked(node: number): Promise<void> {
    const tab = this.active!
    this.endPointing()
    const element = await elementOf(tab, node, this.folder)
    const picture = await pictureOf(tab, element.rect)
    const { width, height } = tab.fitted
    const mark: Mark = { id: newId('mark'), note: '', url: tab.url, size: { device: this.look.device, width, height }, element, picture: null }
    this.pictures.set(mark.id, picture)
    this.leave()
    this.marks = [...this.marks, mark]
    this.writing = mark.id
    this.emit('change')
  }
  /** They become files only when they go to a session. */
  private readonly pictures = new Map<string, Buffer>()

  picture(id: string): Buffer | null {
    return this.pictures.get(id) ?? null
  }

  /** What should change about a marked element; an empty note takes the mark back. */
  note(id: string, note: string): void {
    this.writing = null
    if (note.trim()) this.marks = this.marks.map((mark) => (mark.id === id ? { ...mark, note: note.trim() } : mark))
    else this.dropMark(id)
    this.emit('change')
  }
  rewrite(id: string): void {
    this.writing = id
    this.emit('change')
  }
  dropMark(id: string): void {
    this.marks = this.marks.filter((mark) => mark.id !== id)
    this.pictures.delete(id)
    if (this.writing === id) this.writing = null
    // The row that showed it is gone, too.
    void this.showMark(null)
    this.emit('change')
  }

  /** Shows in the page which element a mark means. */
  async showMark(id: string | null): Promise<void> {
    const cdp = this.active?.contents ? this.active.cdp : null
    if (!cdp) return
    const mark = this.marks.find((one) => one.id === id)
    if (mark && mark.url === this.active!.url) await highlight(cdp, { selector: mark.element.selector }).catch(() => {})
    else hideHighlight(cdp)
  }

  /** The marks for a session's message box, with their pictures as files of the session. They are gone from here then. */
  async takeMarks(run: string): Promise<MarksCard | null> {
    const taken = this.marks.filter(({ note }) => note)
    if (taken.length === 0) return null
    const folder = this.filesDir(run)
    await fsp.mkdir(folder, { recursive: true })
    const marks = await Promise.all(taken.map(async (mark): Promise<Mark> => {
      const picture = this.pictures.get(mark.id)
      if (!picture) return mark
      const file = path.join(folder, `${mark.id}.png`)
      await fsp.writeFile(file, picture)
      return { ...mark, picture: file }
    }))
    for (const { id } of marks) this.pictures.delete(id)
    this.marks = this.marks.filter(({ id }) => !marks.some((mark) => mark.id === id))
    void this.showMark(null)
    this.emit('change')
    return { title: marks.length === 1 ? marks[0]!.note : text('browser.marks', { n: marks.length }), detail: marks.length === 1 ? marks[0]!.element.text || marks[0]!.element.selector : marks.map(({ note }) => note).join(' · '), picture: marks[0]!.picture, text: marksText(marks) }
  }

  // ---- the user and agents ---------------------------------------------------------------

  /** Set while a press comes from an agent and not from the user's hand. */
  byAgent = false

  /** An agent works in the page now. */
  get isUsed(): boolean {
    return this.acting !== null && !this.acting.paused
  }

  private userActs(): void {
    if (this.byAgent) return
    this.userWent = performance.now()
    this.used = performance.now()
    // They reach into a page an agent works in: from now on it is theirs. One that only looks is not in their way.
    if (this.isUsed && this.acting!.did && !LOOKS.has(this.acting!.did.kind)) this.takeOver(true)
  }

  takeOver(taken: boolean): void {
    if (!this.acting) return
    this.acting = { ...this.acting, paused: taken }
    this.settle()
    this.emit('change')
  }

  setActing(acting: Acting | null): void {
    this.acting = acting
    this.used = performance.now()
    this.settle()
    this.emit('change')
  }

  close(): void {
    this.asks.drop(null)
    for (const tab of this.tabs.splice(0)) tab.close()
    this.active = null
    this.removeAllListeners()
  }
}
