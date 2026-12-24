import { BrowserWindow, webContents } from 'electron'
import type { BrowserKey, BrowserState, Device, LogEntry, MarksCard, PageScheme, Rect, Starts } from '../../shared/browser'
import type { App } from '../app'
import { accept } from '../browser/guard'
import { snapshot } from '../ipc/live'
import { callingWindow } from '../ipc/server'
import { openOutside } from '../windows'

/** Programs start servers on their own: they are asked for again this often, only while an empty browser is on screen in front of the user. */
const STARTS_MS = 2500

/** The window a call came from. */
const caller = (): BrowserWindow => BrowserWindow.fromWebContents(webContents.fromId(callingWindow())!)!

/** The browser of a task: where it is in the window, where it goes, what the user marks in it. */
export const browserFeature = (app: App) => {
  const of = (key: BrowserKey) => app.browsers.of(key)
  return {
    call: {
      /** Puts it at its place in the window. `cut`: what lies over its lower end, or `all`. False: another window has it, and this one does not take it. */
      place: (key: BrowserKey, rect: Rect, cut: number | 'all', takes: boolean): boolean => app.browsers.place(caller(), key, rect, cut, takes),
      hide: (key: BrowserKey): void => app.browsers.hide(caller(), key),
      still: (key: BrowserKey): Promise<Uint8Array | null> => of(key).still(),
      focus: (key: BrowserKey): boolean => of(key).focus(),
      /** The keyboard goes from the page back to the window. */
      leave: (_key: BrowserKey): void => caller().webContents.focus(),

      open: (key: BrowserKey, typed: string): void => of(key).open(typed),
      newTab: (key: BrowserKey, typed: string): void => of(key).newTab(typed),
      select: (key: BrowserKey, id: string): void => of(key).select(id),
      step: (key: BrowserKey, by: 1 | -1): void => of(key).step(by),
      closeTab: (key: BrowserKey, id: string): void => of(key).closeTab(id),
      go: (key: BrowserKey, where: 'back' | 'forward' | 'reload' | 'fresh' | 'stop'): void => {
        const tab = of(key).active
        if (where === 'stop') tab?.contents?.stop()
        else if (where === 'fresh') tab?.reload(true)
        else tab?.[where]()
      },
      look: (key: BrowserKey, change: { device?: Device; scheme?: PageScheme; zoom?: number }): void => of(key).setLook(change),
      zoom: (key: BrowserKey, step: -1 | 0 | 1): void => of(key).zoomBy(step),
      find: (key: BrowserKey, query: string, how: { next?: boolean; back?: boolean }): void => of(key).active?.find(query, how),
      openOutside: (key: BrowserKey): void => openOutside(of(key).active?.url ?? ''),
      inspect: (key: BrowserKey): void => of(key).active?.contents?.openDevTools({ mode: 'detach' }),
      /** Opens the page although its certificate is not valid. */
      acceptCertificate: (key: BrowserKey): void => {
        const tab = of(key).active
        if (!tab?.refused) return
        accept(tab.refused.url, tab.refused.fingerprint)
        tab.reload()
      },
      /** Signs out everywhere: cookies and storage of this project's browsers. */
      clearData: async (key: BrowserKey): Promise<void> => {
        const { session, active } = of(key)
        await session.clearStorageData()
        await session.clearCache()
        active?.reload(true)
      },
      clearLog: (key: BrowserKey): void => of(key).active?.log.clear(),

      point: (key: BrowserKey, on: boolean): Promise<void> => of(key).point(on),
      note: (key: BrowserKey, mark: string, note: string): void => of(key).note(mark, note),
      rewrite: (key: BrowserKey, mark: string): void => of(key).rewrite(mark),
      dropMark: (key: BrowserKey, mark: string): void => of(key).dropMark(mark),
      showMark: (key: BrowserKey, mark: string | null): Promise<void> => of(key).showMark(mark),
      markPicture: (key: BrowserKey, mark: string): Uint8Array | null => of(key).picture(mark),
      /** The marks for the message box of a session. */
      takeMarks: (key: BrowserKey, run: string): Promise<MarksCard | null> => of(key).takeMarks(run),

      answer: (key: BrowserKey, ask: string, value: string | null): void => of(key).asks.answer(ask, value),
      takeOver: (key: BrowserKey, taken: boolean): void => of(key).takeOver(taken),
      start: (key: BrowserKey, command: string): string => app.browsers.start(key, command)
    },
    live: {
      state: snapshot<BrowserKey, BrowserState>((key) => of(key).state, (key, changed) => of(key).on('change', changed)),
      log: snapshot<BrowserKey, LogEntry[]>((key) => [...(of(key).active?.log.entries ?? [])], (key, changed) => {
        const stops = [of(key).on('log', changed), of(key).on('change', changed)]
        return () => stops.forEach((stop) => stop())
      }),
      starts: snapshot<BrowserKey, Starts>((key) => app.browsers.starts(key), (_key, changed) => {
        const clock = setInterval(() => app.sessions.inFront && changed(), STARTS_MS)
        const off = app.sessions.on('front', (front) => front && changed())
        return () => {
          off()
          clearInterval(clock)
        }
      })
    }
  }
}
