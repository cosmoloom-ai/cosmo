import type { BrowserWindow } from 'electron'
import { Emitter } from '../core/util/emitter'
import type { Shown } from '../shared/page'
import { sendCommand } from './ipc/server'
import type { PrefsFile } from './prefs_file'
import { bringToFront, openWindow } from './windows'

interface Events {
  /** It was opened; it is not on screen yet. */
  open: BrowserWindow
  /** Another page is on screen. */
  page: Shown | null
}

/** The window with everything in it. There is one, and Cosmo ends with it. */
export class MainWindow extends Emitter<Events> {
  private window: BrowserWindow | null = null
  /** What its page is asked to do before it is there; null once it listens. */
  private waiting: [id: string, payload: unknown][] | null = []
  /** The page on screen; null: no workspace is open. */
  shown: Shown | null = null

  constructor(private readonly prefs: PrefsFile) {
    super()
  }

  /** The window, if it is open. */
  get current(): BrowserWindow | null {
    return this.window && !this.window.isDestroyed() ? this.window : null
  }

  /** Opens it, or brings it to the front. */
  show(): BrowserWindow {
    const { current } = this
    if (current) {
      bringToFront(current)
      return current
    }
    const { look, window_blur: blur } = this.prefs.get()
    const window = (this.window = openWindow({ view: 'main', look, blur }))
    this.waiting = []
    // Loaded again (while Cosmo is developed, or after its page crashed): the page listens anew.
    window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) this.waiting ??= []
    })
    this.emit('open', window)
    return window
  }

  /** The page shows its first view and hears what it is asked. */
  pageReady(): void {
    const asked = this.waiting ?? []
    this.waiting = null
    for (const [id, payload] of asked) this.send(id, payload)
  }

  /** What the window shows now. */
  shows(shown: Shown | null): void {
    this.shown = shown
    this.emit('page', shown)
  }

  /** Has the page run a command, in front of the user. */
  run(id: string, payload?: unknown): void {
    this.show()
    this.send(id, payload)
  }

  /** Has the page run a command where it is. */
  send(id: string, payload?: unknown): void {
    if (this.waiting) this.waiting.push([id, payload])
    else if (this.current) sendCommand(this.current.webContents, id, payload)
  }
}
