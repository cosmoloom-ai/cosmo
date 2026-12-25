import path from 'node:path'
import { type BaseWindow, type BrowserWindowConstructorOptions, type NavigationEntry, type Session, WebContentsView } from 'electron'
import { isWeb, otherApp } from '../../core/browser/address'
import { Refs } from '../../core/browser/outline'
import { newId } from '../../core/model'
import { Emitter } from '../../core/util/emitter'
import type { Device, Failure, Found, PageScheme, Rect, TabInfo } from '../../shared/browser'
import { fit } from '../../shared/browser'
import { Cdp } from './cdp'
import { isAccepted, isAllowedFile } from './guard'
import { PageLog } from './log'

/** What a tab needs from the browser it is in. */
export interface TabHost {
  readonly session: Session
  readonly folder: string
  window(): BaseWindow | null
  /** A page opened another one. */
  adopt(options: BrowserWindowConstructorOptions): Electron.WebContents
  openTab(url: string, behind: boolean): void
  openApp(app: string, url: string): void
  dialog(tab: Tab, question: { dialog: 'alert' | 'confirm' | 'prompt'; text: string; value: string }): Promise<[ok: boolean, text: string]>
}

export interface Look {
  device: Device
  scheme: PageScheme
  zoom: number
}

interface Events {
  change: void
  log: void
  /** Another page is there; what was known of the elements is not true any more. */
  page: void
  /** The page exists from now on: whoever listens to it listens now. */
  born: Electron.WebContents
}

/** The page is loaded again by itself after it crashed, but not without end. */
const [CRASHES, CRASHES_MS] = [3, 60_000]
/** A window a page opens counts as the user's wish this long after they pressed something in it. */
const GESTURE_MS = 3000
const ABORTED = -3
const LARGEST_ICON = 200_000
/** The corners of its place in the window (`stage` in the window's styles). */
const ROUND = 8
/** Before a page is on screen for the first time. */
export const FIRST_PLACE: Rect = { x: 0, y: 0, width: 1280, height: 800 }

const PRELOAD = path.join(import.meta.dirname, '../preload/page.cjs')

/**
 * Where a page is: on screen; `aside`, at work for an agent without a place there; `covered` for a moment by something of Cosmo's, a still picture
 * in its place; or at rest.
 */
export type Standing = 'shown' | 'aside' | 'covered' | 'resting'
/**
 * So much of a page that is `aside` reaches into the corner of its window, where its own round corner leaves nothing to be seen of it. A page wholly
 * outside, or hidden, the engine draws once a second at most, and a picture of it may never come.
 */
const CORNER = 2

type RunDialog = (info: { dialogType: 'alert' | 'confirm' | 'prompt'; messageText: string; defaultPromptText: string }, answer: (ok: boolean, text: string) => void) => void

/** One page of a browser. Its web contents exist only while it is needed: put to sleep, a tab is its address and history. */
export class Tab extends Emitter<Events> {
  readonly id = newId('page')
  readonly refs = new Refs()
  readonly log = new PageLog(() => this.emit('log'))
  view: WebContentsView | null = null
  cdp: Cdp | null = null
  url = ''
  title = ''
  icon: string | null = null
  loading = false
  failure: Failure | null = null
  found: Found | null = null
  /** The certificate that was refused last, to accept it. */
  refused: { url: string; fingerprint: string } | null = null
  private asleep: { entries: NavigationEntry[]; index: number } | null = null
  private readonly crashes: number[] = []
  private pressed = -Infinity
  private standing: Standing = 'resting'
  private isHeld = false
  private cut = 0
  /** The window the page is a child of. */
  private parent: BaseWindow | null = null
  /** What the engine was told last about size and colours, so that it hears only what is new. */
  private told = ''

  constructor(private readonly host: TabHost, private place: Rect, private look: Look) {
    super()
  }

  get contents(): Electron.WebContents | null {
    return this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null
  }

  get info(): TabInfo {
    return { id: this.id, url: this.url, title: this.title, icon: this.icon, loading: this.loading }
  }

  /** The page, awake. */
  wake(): Electron.WebContents {
    const known = this.contents
    if (known) return known
    const view = new WebContentsView({ webPreferences: this.preferences })
    this.take(view)
    const asleep = this.asleep
    this.asleep = null
    if (asleep && asleep.entries.length > 0) void view.webContents.navigationHistory.restore(asleep).catch(() => {})
    else if (this.url) void view.webContents.loadURL(this.url).catch(() => {})
    return view.webContents
  }

  private get preferences(): Electron.WebPreferences {
    return { preload: PRELOAD, session: this.host.session, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, spellcheck: false, navigateOnDragDrop: false }
  }

  /** The page another one opened, with its tie to it. */
  adopt(options: BrowserWindowConstructorOptions & { webContents?: Electron.WebContents }): Electron.WebContents {
    this.take(new WebContentsView({ webPreferences: { ...options.webPreferences, ...this.preferences }, ...(options.webContents && { webContents: options.webContents }) }))
    return this.view!.webContents
  }

  private take(view: WebContentsView): void {
    this.view = view
    this.told = ''
    this.standing = 'resting'
    this.isHeld = false
    // Pages count on white where they paint nothing.
    view.setBackgroundColor('#ffffff')
    view.setVisible(false)
    const contents = view.webContents
    this.cdp = new Cdp(contents)
    this.parent = null
    this.join()
    if (process.env.COSMO_TEST) contents.setAudioMuted(true)
    this.listen(contents)
    this.emit('born', contents)
    this.apply()
  }

  /** Goes to the window its browser is in now. */
  join(): void {
    const { view, parent } = this
    const window = this.host.window()
    if (!view || window === parent) return
    if (parent && !parent.isDestroyed()) parent.contentView.removeChildView(view)
    window?.contentView.addChildView(view)
    this.parent = window
  }

  private listen(contents: Electron.WebContents): void {
    const change = (): void => this.emit('change')
    contents.on('did-start-loading', () => {
      this.loading = true
      change()
    })
    contents.on('did-stop-loading', () => {
      this.loading = false
      // What was asked for may have been a download, and the page is still the one before.
      if (!this.failure) this.url = contents.getURL() || this.url
      change()
    })
    contents.on('did-start-navigation', ({ isMainFrame, isSameDocument, url }) => {
      if (!isMainFrame || isSameDocument) return
      this.failure = null
      this.url = url
      this.log.leaves()
      change()
    })
    contents.on('did-navigate', (_, url) => {
      this.url = url
      this.title = ''
      this.icon = null
      this.refs.clear()
      this.found = null
      this.log.arrived()
      this.emit('page')
      change()
    })
    contents.on('did-navigate-in-page', (_, url, isMainFrame) => {
      if (!isMainFrame) return
      this.url = url
      change()
    })
    contents.on('page-title-updated', (_, title) => {
      this.title = title
      change()
    })
    contents.on('page-favicon-updated', (_, icons) => void this.readIcon(icons))
    contents.on('did-fail-load', (_, code, name, url, isMainFrame) => {
      if (!isMainFrame || code === ABORTED) return
      this.log.arrived()
      this.fail(name, url)
    })
    contents.on('render-process-gone', (_, { reason: why }) => this.crashed(why))
    contents.on('console-message', ({ level, message, sourceId, lineNumber }) => this.log.console(level, message, sourceId, lineNumber))
    contents.on('found-in-page', (_, { matches, activeMatchOrdinal }) => {
      if (this.found) this.found = { ...this.found, total: matches, current: activeMatchOrdinal }
      change()
    })
    contents.on('certificate-error', (event, url, error, certificate, answer, isMainFrame) => {
      event.preventDefault()
      const known = isAccepted(url, certificate.fingerprint)
      if (!known && isMainFrame) {
        this.refused = { url, fingerprint: certificate.fingerprint }
        this.fail(error.replace(/^net::/, ''), url)
      }
      // Not at once: of a request the page made behind its back, Electron still reads what an answer frees, and all of Cosmo would end.
      setImmediate(() => answer(known))
    })
    // A page that asks "really leave?" must not keep the user in it.
    contents.on('will-prevent-unload', (event) => event.preventDefault())
    const check = (event: { preventDefault(): void; url: string; isMainFrame: boolean }): void => {
      if (this.mayGo(event.url)) return
      event.preventDefault()
      const app = otherApp(event.url)
      if (app && this.wasPressed) this.host.openApp(app, event.url)
    }
    contents.on('will-frame-navigate', check)
    contents.on('will-redirect', check)
    contents.setWindowOpenHandler(({ url, disposition }) => {
      const app = otherApp(url)
      if (app && this.wasPressed) this.host.openApp(app, url)
      if (!this.wasPressed || !this.mayGo(url)) return { action: 'deny' }
      if (disposition === 'background-tab') {
        this.host.openTab(url, true)
        return { action: 'deny' }
      }
      return { action: 'allow', outlivesOpener: true, createWindow: (options) => this.host.adopt(options) }
    })
    contents.on('before-mouse-event', (_, { type }) => type === 'mouseDown' && this.press())
    contents.on('before-input-event', (_, { type }) => type === 'keyDown' && this.press())
    this.takeDialogs(contents)
  }

  /** Something was pressed in the page, by the user or an agent. */
  press(): void {
    this.pressed = performance.now()
  }
  private get wasPressed(): boolean {
    return performance.now() - this.pressed < GESTURE_MS
  }

  private mayGo(url: string): boolean {
    return isWeb(url) || url === 'about:blank' || url.startsWith('about:srcdoc') || url.startsWith('blob:') || (url.startsWith('file:') && isAllowedFile(url, this.host.folder))
  }

  /**
   * The questions of a page (`alert`, `confirm`, `prompt`) are shown in the browser: a window of the system would stop all of Cosmo, and an agent could
   * not answer it. Electron has no public way for this; without the event they stay as they are.
   */
  private takeDialogs(contents: Electron.WebContents): void {
    const emitter = contents as unknown as NodeJS.EventEmitter
    if (emitter.listenerCount('-run-dialog') === 0) return
    emitter.removeAllListeners('-run-dialog')
    const ask: RunDialog = ({ dialogType, messageText, defaultPromptText }, answer) =>
      void this.host.dialog(this, { dialog: dialogType, text: messageText, value: defaultPromptText ?? '' }).then(([ok, text]) => answer(ok, text), () => answer(false, ''))
    emitter.on('-run-dialog', ask)
  }

  private fail(name: string, url: string): void {
    const code = name.replace(/^net::/, '')
    const kind: Failure['kind'] = /CERT|SSL/.test(code) ? 'certificate' : /CONNECTION_REFUSED|CONNECTION_RESET|EMPTY_RESPONSE/.test(code) ? 'refused' : /NAME_NOT_RESOLVED/.test(code) ? 'name'
      : /INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE/.test(code) ? 'offline' : /BLOCKED|ACCESS_DENIED|UNSAFE_PORT|FILE_NOT_FOUND/.test(code) ? 'blocked' : 'other'
    this.failure = { kind, url, code }
    this.url = url
    this.icon = null
    this.emit('change')
  }

  private crashed(why: string): void {
    // One that is put to sleep or closed has no view any more.
    if (why === 'clean-exit' || !this.contents) return
    const now = performance.now()
    this.crashes.push(now)
    while (this.crashes.length > 0 && now - this.crashes[0]! > CRASHES_MS) this.crashes.shift()
    if (this.crashes.length <= CRASHES) this.contents?.reload()
    else {
      this.failure = { kind: 'crashed', url: this.url, code: why }
      this.emit('change')
    }
  }

  private async readIcon(icons: readonly string[]): Promise<void> {
    const url = icons.find((icon) => isWeb(icon) || icon.startsWith('data:image/'))
    const page = this.url
    if (!url) return
    const icon = url.startsWith('data:') ? url : await this.host.session.fetch(url).then(async (answer) => {
      const type = answer.headers.get('content-type') ?? ''
      const bytes = Buffer.from(await answer.arrayBuffer())
      return answer.ok && type.startsWith('image/') ? `data:${type};base64,${bytes.toString('base64')}` : null
    }).catch(() => null)
    if (this.url !== page || !icon || icon.length > LARGEST_ICON) return
    this.icon = icon
    this.emit('change')
  }

  // ---- going somewhere -------------------------------------------------------------

  go(url: string): void {
    this.failure = null
    this.url = url
    this.emit('change')
    if (!this.mayGo(url)) return this.fail('ERR_BLOCKED', url)
    if (this.contents) void this.contents.loadURL(url).catch(() => {})
    else {
      this.asleep = null
      this.wake()
    }
  }

  back(): void {
    this.wake().navigationHistory.goBack()
  }
  forward(): void {
    this.wake().navigationHistory.goForward()
  }

  /** Loads it again. `hard`: without what the browser kept of it. */
  reload(hard = false): void {
    const failed = this.failure
    this.failure = null
    if (failed) return this.go(failed.url)
    if (!this.contents) return void this.wake()
    if (hard) this.wake().reloadIgnoringCache()
    else this.wake().reload()
  }

  get history(): { canBack: boolean; canForward: boolean } {
    if (this.asleep) return { canBack: this.asleep.index > 0, canForward: this.asleep.index < this.asleep.entries.length - 1 }
    const history = this.contents?.navigationHistory
    return { canBack: history?.canGoBack() ?? false, canForward: history?.canGoForward() ?? false }
  }

  find(query: string, { next = false, back = false } = {}): void {
    const contents = this.contents
    if (!contents) return
    if (!query) {
      contents.stopFindInPage('clearSelection')
      this.found = null
      return this.emit('change')
    }
    this.found = { query, total: this.found?.query === query ? this.found.total : 0, current: this.found?.current ?? 0 }
    contents.findInPage(query, { forward: !back, findNext: !next })
  }

  // ---- on screen -------------------------------------------------------------------

  /** Where it is in the window, and how it is looked at. `cut`: this much of its lower end is not shown, though the page does not change its size. */
  settle(place: Rect, look: Look, cut: number, standing: Standing): void {
    this.place = place
    this.look = look
    this.cut = cut
    this.stand(standing)
    this.apply()
  }

  private stand(standing: Standing): void {
    const { view, contents } = this
    if (!view || !contents || standing === this.standing) return
    this.standing = standing
    // The order matters: a page that is told to rest while it is on screen stays hidden to itself for good.
    if (standing !== 'resting') contents.setBackgroundThrottling(false)
    view.setVisible(standing === 'shown' || standing === 'aside')
    if (standing === 'resting') contents.setBackgroundThrottling(true)
  }

  /**
   * While an agent works in it, the page counts as seen and as the one with the keyboard. Else one that comes up while Cosmo is wholly behind another
   * program's window paints nothing, and until it has painted the engine throws away every press.
   */
  hold(on: boolean): void {
    if (!this.contents || on === this.isHeld) return
    this.isHeld = on
    this.cdp!.try('Emulation.setFocusEmulationEnabled', { enabled: on })
  }

  /** Another tab is on screen now. */
  rest(): void {
    this.hold(false)
    this.stand('resting')
  }

  get fitted() {
    return fit(this.place, this.look.device, this.look.zoom)
  }

  private apply(): void {
    if (!this.view || !this.contents) return
    const { cut } = this
    const { view, width, height, scale } = this.fitted
    const seen = Math.max(1, view.height - cut)
    const at = this.standing === 'aside' ? { x: CORNER - view.width, y: CORNER - seen } : { x: this.place.x + view.x, y: this.place.y + view.y }
    this.view.setBorderRadius(ROUND)
    this.view.setBounds({ ...at, width: view.width, height: seen })
    const { device, scheme, zoom } = this.look
    const isPlain = device === 'full' && zoom === 100 && cut <= 0
    const size = isPlain ? null : { width, height, scale, mobile: device !== 'full', deviceScaleFactor: device === 'full' ? 0 : device === 'phone' ? 3 : 2 }
    const told = JSON.stringify([size, scheme])
    if (told === this.told || (this.told === '' && isPlain && scheme === 'system')) return
    this.told = told
    if (size) this.cdp!.try('Emulation.setDeviceMetricsOverride', size)
    else this.cdp!.try('Emulation.clearDeviceMetricsOverride')
    this.cdp!.try('Emulation.setEmulatedMedia', { features: scheme === 'system' ? [] : [{ name: 'prefers-color-scheme', value: scheme }] })
  }

  sleep(): void {
    const contents = this.contents
    if (!contents) return
    const { navigationHistory } = contents
    this.asleep = { entries: navigationHistory.getAllEntries(), index: navigationHistory.getActiveIndex() }
    if (this.failure) this.asleep = null
    this.end()
    this.emit('change')
  }

  /** The state of a tab that was open when Cosmo ended. */
  recall(url: string, title: string): void {
    this.url = url
    this.title = title
  }

  private end(): void {
    const { view } = this
    this.view = null
    this.cdp = null
    this.loading = false
    this.found = null
    this.refs.clear()
    if (!view) return
    if (this.parent && !this.parent.isDestroyed()) this.parent.contentView.removeChildView(view)
    this.parent = null
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false })
  }

  close(): void {
    this.end()
    this.removeAllListeners()
  }
}
