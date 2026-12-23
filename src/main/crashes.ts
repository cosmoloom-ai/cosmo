import fs from 'node:fs'
import path from 'node:path'
import { app as electron, type BrowserWindow, dialog } from 'electron'
import { logWarn } from '../core/store'
import { record, recordLast } from './crash_report'
import type { MainWindow } from './main_window'
import { text } from './text'

/** A page that is gone again this soon would only go on like that. */
const AGAIN_MS = 10_000

/** Reports what ends without anybody asking for it, and loads the page again when only that is gone: the agents go on meanwhile. */
export function watchCrashes(main: MainWindow): void {
  const version = electron.getVersion()
  // There while Cosmo runs. A dump alone can be of a helper that started again by itself; a file alone, of a power cut.
  const running = path.join(electron.getPath('userData'), 'running')
  if (fs.existsSync(running)) recordLast(electron.getPath('crashDumps'), version)
  fs.writeFileSync(running, '')
  electron.on('will-quit', () => fs.rmSync(running, { force: true }))

  let last = -Infinity
  const load = (window: BrowserWindow): void => {
    last = performance.now()
    window.webContents.reload()
  }
  main.on('open', (window) => {
    window.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
      if (reason === 'clean-exit' || window.isDestroyed()) return
      // Somebody ended it: there is nothing to report.
      if (reason === 'killed') logWarn('the page was ended from outside')
      else record('window', `${reason} (${exitCode})`, version)
      if (performance.now() - last > AGAIN_MS) return load(window)
      void dialog.showMessageBox(window, { type: 'error', message: text('crash.again'), detail: text('crash.again_hint'), buttons: [text('crash.load'), text('menu.quit')], defaultId: 0, cancelId: 0 })
        .then(({ response }) => (response === 0 ? load(window) : electron.quit()))
    })
  })
}
