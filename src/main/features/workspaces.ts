import { BrowserWindow, dialog } from 'electron'
import { workspace_trust } from '../../core/config'
import type { RecentFolder, TrustQuestion, WorkspaceList } from '../../shared/app'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text } from '../text'
import { asFolder } from '../workspaces'

export const workspacesFeature = (app: App, ready: Promise<void>) => ({
  call: {
    /** Opens a folder and returns the path that names it from then on. */
    open: (folder: string): Promise<string> => app.workspaces.open(folder),
    /** Lets the user choose a folder; null when they choose none. */
    async choose(): Promise<string | null> {
      const { filePaths: [folder] } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow()!, { title: text('welcome.open'), properties: ['openDirectory', 'createDirectory'] })
      return folder ? app.workspaces.open(folder) : null
    },
    show: (root: string): void => app.workspaces.show(root),
    move: (root: string, to: number): void => app.workspaces.move(root, to),
    close: (root: string): Promise<void> => app.workspaces.close(root),
    /** What closing it would end. */
    running: (root: string): { agents: number; terminals: number } => ({
      agents: app.sessions.of(root).liveCount(), terminals: app.terminals.list(root).terminals.filter(({ status }) => status === 'running').length
    }),
    trustQuestion: (root: string): Promise<TrustQuestion | null> => app.workspaces.trustQuestion(root),
    setTrusted: (root: string, trusted: boolean): void => workspace_trust.setTrusted(app.workspaces.get(root).root, trusted),
    /** Takes trust back, also of a folder that is not open. */
    untrust: (folder: string): void => workspace_trust.setTrusted(folder, false)
  },
  live: {
    /** Comes once everything that was open is open again, so a window never shows half of it. */
    all: snapshot<'all', WorkspaceList>(async () => (await ready, app.workspaces.list()), (_key, changed) => app.workspaces.on('change', changed)),
    workedIn: snapshot<'all', RecentFolder[]>(() => app.workspaces.workedIn(), (_key, changed) => app.workspaces.on('change', changed)),
    /** Every folder the user trusts, open or not. */
    trusted: snapshot<'all', RecentFolder[]>(() => workspace_trust.entries().map(asFolder), (_key, changed) => workspace_trust.onChange(changed))
  }
})
