import { app as electron, BrowserWindow, dialog, powerMonitor } from 'electron'
import { logWarn } from '../core/store'
import * as term from '../core/term'
import { sleep } from '../core/util/async'
import { reason } from '../core/util/paths'
import { Emitter } from '../core/util/emitter'
import type { QuitHow, QuitQuestion } from '../shared/quitting'
import type { App } from './app'
import { text } from './text'

/** Longest time the end may take, whatever hangs. */
const QUIT_MS = 5_000
/** The background core has this long to say what it runs; after that it is asked for as if it ran something. */
const CORE_MS = 1_000
/** After a signal a page has this long to write what is not saved. One that the signal ended, too, never closes by itself. */
const PAGES_MS = 1_000

/**
 * The end of Cosmo. Closing the window, the menu, a key, the menu bar and an update that is to go in all come here: while something
 * runs the user is asked once, in the window; what they answer ends it.
 */
export class Quitting extends Emitter<{ change: void }> {
  /** What the window asks now. */
  question: QuitQuestion | null = null
  private how: QuitHow | null = null
  private finishing = false
  private closed = false

  constructor(
    private readonly app: App,
    /** Ends this process without taking it apart. */
    private readonly endAtOnce: () => void = () => process.kill(process.pid, 'SIGKILL')
  ) {
    super()
  }

  /** It is settled: every window closes now. */
  get isEnding(): boolean {
    return this.how !== null
  }

  /** Takes part in how Electron ends. */
  listen(): void {
    electron.on('before-quit', (event) => {
      if (this.how) return
      event.preventDefault()
      void this.request()
    })
    this.app.window.on('open', (window) => window.on('close', (event) => {
      if (this.how) return
      event.preventDefault()
      void this.request()
    }))
    electron.on('window-all-closed', () => electron.quit())
    electron.on('will-quit', (event) => {
      if (this.closed) return
      event.preventDefault()
      if (this.finishing) return
      this.finishing = true
      void this.finish()
    })
    // The computer goes down: nobody is there to answer, and it does not wait.
    powerMonitor.on('shutdown', () => (this.how ??= this.normal()))
    // `kill`, Ctrl+C where it was started, or that terminal closes. Electron itself would ask.
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => this.endUnasked())
  }

  /** The user wants to quit. */
  async request(completely = false): Promise<void> {
    if (this.how) return
    // Asked already: the question comes to the front, for what was wanted last.
    if (this.question && (this.question.completely || !completely)) return void this.app.window.show()
    const { agents, terminals } = this.app.running()
    const inCore = completely ? await coreRuns() : false
    if (!(this.app.prefs.get().ask_to_quit || completely) || agents + terminals === 0 && !inCore) return this.end(completely ? 'completely' : this.normal())
    this.question = { agents, terminals, goOn: this.normal() === 'leave' && term.localLiveCount() === 0, completely }
    this.emit('change')
    const window = this.app.window.show()
    if (window.webContents.isCrashed()) this.answer(await askNatively(this.question))
  }

  /** What the user said; null: Cosmo stays. */
  answer(how: QuitHow | null): void {
    if (!this.question) return
    this.question = null
    this.emit('change')
    if (how) this.end(how)
    else this.app.updater.stay()
  }

  /** Nobody is there to answer. */
  private endUnasked(): void {
    if (!this.how) this.end(this.normal())
    setTimeout(() => {
      for (const window of BrowserWindow.getAllWindows()) window.destroy()
    }, PAGES_MS)
  }

  private normal(): QuitHow {
    return this.app.settings.get().keep_running_in_background ? 'leave' : 'stop'
  }

  private end(how: QuitHow): void {
    this.how = how
    electron.quit()
  }

  private async finish(): Promise<void> {
    const { app } = this
    const closing = app.close(this.how ?? this.normal()).catch((e: unknown) => {
      logWarn(`quitting: ${reason(e)}`)
      return false
    })
    const isClean = await Promise.race([closing, sleep(QUIT_MS).then(() => {
      logWarn('quitting took too long')
      return false
    })])
    // A new version goes in as the very last thing.
    await app.updater.quit().catch((e: unknown) => logWarn(`update: ${reason(e)}`))
    this.closed = true
    // Taken apart while one of its programs dies, Electron would crash.
    if (!isClean) return this.endAtOnce()
    // Not within the event: Electron takes no new quit until it has called this one off.
    setImmediate(() => electron.quit())
  }
}

/** Whether the background core runs something, of an earlier Cosmo too; one that does not answer may. */
const coreRuns = (): Promise<boolean> => Promise.race([term.keptSessions().then((kept) => kept.some(({ exited }) => exited === null)), sleep(CORE_MS).then(() => true)])

/** The page is gone and cannot ask. */
async function askNatively({ goOn, completely }: QuitQuestion): Promise<QuitHow | null> {
  const [title, action] = completely ? ['quit.completely_title', 'quit.completely_action'] : ['quit.title', goOn ? 'quit.leave' : 'quit.action']
  const { response } = await dialog.showMessageBox({ type: 'question', message: text(title), buttons: [text(action), text('common.cancel')], defaultId: 0, cancelId: 1 })
  return response !== 0 ? null : completely ? 'completely' : goOn ? 'leave' : 'stop'
}
