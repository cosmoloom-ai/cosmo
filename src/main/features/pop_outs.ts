import type { Page } from '../../shared/page'
import type { PopOut } from '../../shared/pop_outs'
import { isCommand } from '../../shared/shortcuts'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** Pages in windows of their own, and what those windows leave to the main one. */
export const popOutsFeature = ({ popOuts, window }: App) => ({
  call: {
    /** Opens a page in a window of its own, or shows the one it is in. */
    open: (root: string, page: Page): void => popOuts.open(root, page),
    /** Closes that window: the page is in the main one again. */
    close: (root: string, page: Page): void => popOuts.close(root, page),
    stayOnTop: (root: string, page: Page, on: boolean): void => popOuts.stayOnTop(root, page, on),
    /** What the window shows was renamed. */
    renamed: (root: string, from: Page, to: Page): void => popOuts.renamed(root, from, to),
    showInMain: (root: string, page: Page): void => window.run('page.show', { root, page }),
    openInMain: (overlay: { kind: string; options: object }): void => window.run('overlay.show', overlay),
    runInMain(id: string): void {
      if (isCommand(id)) window.run(id)
    }
  },
  live: {
    list: snapshot<'all', PopOut[]>(() => popOuts.list(), (_key, changed) => popOuts.on('change', changed))
  }
})
