import path from 'node:path'
import { mayRead } from '../../core/git'
import { now } from '../../core/model'
import { inside } from '../../core/util/paths'
import { displayName, load, update } from '../../core/worktree_meta'
import { list } from '../../core/worktrees'
import type { JumpShell, JumpTree } from '../../shared/palette'
import type { App } from '../app'

/** What the palette finds beside what the window knows already. */
export const paletteFeature = (app: App) => ({
  call: {
    /** The checkouts of every open project; no git runs for it. */
    trees: async (): Promise<JumpTree[]> => {
      const all = app.workspaces.all().filter(({ root, ws }) => ws.isGit() && mayRead(root)).map(async ({ root, ws }): Promise<JumpTree[]> => {
        const meta = load(ws.store)
        const trees = await list(root).catch(() => [])
        return trees.filter(({ prunable }) => !prunable).map(({ path: folder, branch, is_main }) => {
          const { focused_at, pr } = meta.get(folder)
          return { root, project: path.basename(root), path: folder, name: displayName(meta.get(folder), branch, folder), branch, is_main, focused_at, pull: pr }
        })
      })
      return (await Promise.all(all)).flat()
    },
    /** The terminals of every open project. */
    shells: (): JumpShell[] => app.workspaces.all().flatMap(({ root }) => app.terminals.list(root).terminals.map((shell) => ({ root, shell }))),
    /** Somebody goes to a worktree: it is among the recent ones from now on. */
    visited: (root: string, folder: string): void => update(app.workspaces.get(root).ws.store, folder, (meta) => void (meta.focused_at = now())),
    /** A terminal in a folder: one that is there, or a new one. */
    terminalIn: (root: string, folder: string): string =>
      app.terminals.of(root).list().find(({ id }) => inside(app.terminals.folder({ root, id }), folder))?.id ?? app.terminals.create(root, { folder })
  }
})
