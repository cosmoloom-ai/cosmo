import './data_folder'
import fs from 'node:fs'
import path from 'node:path'
import { app as electron, BrowserWindow, crashReporter, dialog, nativeTheme, systemPreferences } from 'electron'
import { setSystemLocale } from '../core/i18n'
import { installCli } from '../core/install_cli'
import { importLoginShellPath } from '../core/shells'
import { logWarn } from '../core/store'
import { waitForPrevious } from '../core/update'
import { reason } from '../core/util/paths'
import { App } from './app'
import { folderIn, type Named } from './command_line'
import { record } from './crash_report'
import { watchCrashes } from './crashes'
import { createFeatures } from './features'
import { registerFileScheme, serveFiles } from './file_protocol'
import { serveIpc } from './ipc/server'
import { installMenus } from './menus'
import { serveOneShots } from './one_shots'
import { drawThumbs, serveScreens } from './screens/protocol'
import { text, why } from './text'
import { keepTray } from './tray'
import { isOurs, paintWindows } from './windows'

// Cosmo opens its windows itself. After an end by force macOS would ask about them first, in front of everything, and nothing starts until it is answered.
if (process.platform === 'darwin') systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true })
registerFileScheme()
// Dumps stay on this computer: they only tell the next start that there was a crash.
crashReporter.start({ uploadToServer: false })
process.on('uncaughtException', (error) => logWarn(`uncaught: ${error.stack ?? error.message}`))
process.on('unhandledRejection', (error) => logWarn(`unhandled rejection: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`))

/** Without packaging, the second name is the program itself. */
const folderFrom = (args: readonly string[], cwd: string): Named => folderIn(args, cwd, electron.isPackaged ? 1 : 2)

async function start(): Promise<void> {
  // Before the window is there, a folder dropped on the Dock's icon comes as an event.
  let dropped: string | null = null
  electron.on('open-file', (event, file) => {
    event.preventDefault()
    dropped = file
  })
  await electron.whenReady()
  setSystemLocale(electron.getPreferredSystemLanguages()[0] ?? electron.getLocale())
  installCli()
  const app = new App()
  watchCrashes(app.window)
  serveFiles(app)
  serveScreens(app)
  drawThumbs()
  serveOneShots(app)
  const named = dropped ? { folder: dropped, wrong: null } : folderFrom(process.argv, process.cwd())
  // Programs are found on the PATH of the user's shell: before it is known no agent is looked for and none resumes.
  const programs = importLoginShellPath()
  // Listens before the first agent starts: that is where it learns how to call.
  const listening = app.control.start().catch((e: unknown) => logWarn(`control: ${reason(e)}`))
  const ready = Promise.all([programs, listening]).then(() => {
    app.terminals.openFloating()
    return app.workspaces.restore(named.folder)
  })
  void programs.then(() => app.agents.start())
  void ready.then(() => app.automations.start())
  serveIpc(createFeatures(app, ready), isOurs)

  const { window } = app
  const wrong = (name: string): void => app.messages.tell({ title: text('open.no_folder', { path: name }), tone: 'err' })
  if (named.wrong) wrong(named.wrong)
  const openFolder = async (folder: string): Promise<void> => {
    window.show()
    try {
      window.send('workspace.show', await app.workspaces.open(folder))
    } catch (error) {
      app.messages.tell({ title: why(error), tone: 'err' })
    }
  }

  const paint = (): void => paintWindows(app.prefs.get().look, app.prefs.get().window_blur)
  nativeTheme.on('updated', paint)
  app.prefs.on('change', paint)
  const menus = (): void => installMenus((id) => app.popOuts.runInFront(id) || window.run(id), (id) => app.keys.chordsOf(id), !electron.isPackaged)
  app.settings.on('change', menus)
  app.keys.on('change', menus)
  menus()

  electron.removeAllListeners('open-file')
  electron.on('open-file', (event, file) => {
    event.preventDefault()
    void openFolder(fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ? file : path.dirname(file))
  })
  electron.on('activate', () => window.show())
  electron.on('second-instance', (_event, args, cwd) => {
    const { folder, wrong: name } = folderFrom(args, cwd)
    if (name) wrong(name)
    if (folder) void openFolder(folder)
    else window.show()
  })
  const focus = (focused: boolean): void => {
    app.sessions.setFocused(focused)
    app.terminals.setFocused(focused)
  }
  electron.on('browser-window-focus', () => {
    focus(true)
    void app.agents.lookForNew().catch((e: unknown) => logWarn(`agents: ${reason(e)}`))
  })
  electron.on('browser-window-blur', () => focus(BrowserWindow.getFocusedWindow() !== null))
  // Closing the window ends Cosmo; the agents go on in the background core.
  app.quitting.listen()
  keepTray(app, app.quitting)
  window.show()
  void app.updater.start().catch((e: unknown) => logWarn(`updates: ${reason(e)}`))
}

// Opened by a version that makes way for this one: that one has to end first. Not awaited here: Electron is not ready before this file is done.
void waitForPrevious().then(() => (electron.requestSingleInstanceLock() ? start() : electron.quit())).catch((error: unknown) => {
  // Without a window nobody would see why, and the program would stay behind.
  record('app', reason(error), electron.getVersion())
  if (error instanceof Error) logWarn(error.stack ?? '')
  if (!process.env.COSMO_TEST) dialog.showErrorBox(text('crash.start'), why(error))
  electron.exit(1)
})
