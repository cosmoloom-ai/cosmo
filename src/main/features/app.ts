import { app as electron, BrowserWindow, nativeTheme } from 'electron'
import type { ThemePref } from '../../core/config'
import { locale } from '../../core/i18n'
import type { Keys, Message } from '../../shared/app'
import type { Shown } from '../../shared/page'
import type { Prefs, PrefsPatch } from '../../shared/prefs'
import type { QuitHow, QuitQuestion } from '../../shared/quitting'
import type { App } from '../app'
import { snapshot, stream } from '../ipc/live'
import { canStartAtLogin, setStartAtLogin, startsAtLogin } from '../login_item'
import { openOutside } from '../windows'

export const appFeature = (app: App) => ({
  call: {
    setPrefs: (patch: PrefsPatch): Prefs => app.prefs.set(patch),
    setTheme: (theme: ThemePref): void => app.settings.update((config) => void (config.theme = theme)),
    /** From dark to light and back, whatever the system says. */
    toggleTheme: (): void => app.settings.update((config) => void (config.theme = nativeTheme.shouldUseDarkColors ? 'light' : 'dark')),
    reloadConfig: (): void => void app.reloadConfig(),
    openLink: (url: string): void => openOutside(url),
    minimize: (): void => BrowserWindow.getFocusedWindow()?.minimize(),
    /** The main window shows its first view and hears commands. */
    ready: (): void => app.window.pageReady(),
    /** The page on screen; null: no workspace is open. */
    shows: (shown: Shown | null): void => app.window.shows(shown),
    quit: (): void => electron.quit(),
    quitCompletely: (): Promise<void> => app.quitting.request(true),
    /** What the user said to the question of `live.app.quitting`; null: Cosmo stays. */
    answerQuit: (how: QuitHow | null): void => app.quitting.answer(how),
    /** Null where it cannot be set. */
    startsAtLogin: (): boolean | null => (canStartAtLogin() ? startsAtLogin() : null),
    setStartAtLogin: (on: boolean): void => setStartAtLogin(on)
  },
  live: {
    prefs: snapshot<'all', Prefs>(() => app.prefs.get(), (_key, changed) => app.prefs.on('change', changed)),
    /** The language to show: the user's choice, or the system's. */
    locale: snapshot<'all', string>(() => locale(), (_key, changed) => app.settings.on('change', changed)),
    /** Asked before Cosmo ends; null while nobody wants that. */
    quitting: snapshot<'all', QuitQuestion | null>(() => app.quitting.question, (_key, changed) => app.quitting.on('change', changed)),
    keys: snapshot<'all', Keys>(() => app.keys.get(), (_key, changed) => app.keys.on('change', changed)),
    messages: stream<'all', null, Message>((_key, send) => app.messages.follow((message) => send({ patch: message })))
  }
})
