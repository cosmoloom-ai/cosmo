import fs from 'node:fs/promises'
import path from 'node:path'
import { forgetUndo, type Part, undoable, undoOf, writeText } from '../../core/design_updates'
import type { UpdateChoices, UpdateState } from '../../shared/design_updates'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** Diagrams, screens and contracts that follow the code by themselves: what the user turned on, and what came of it. */
export const designUpdatesFeature = (app: App) => {
  const updates = app.designUpdates
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const textOf = (root: string, rel: string): Promise<string | null> => fs.readFile(path.join(root, rel), 'utf8').catch(() => null)
  /** Those that somebody went on with since are not among them. */
  const canUndo = async (root: string): Promise<string[]> => {
    const store = storeOf(root)
    const known = await Promise.all(undoable(store).map(async (rel) => ((undoOf(store, rel, (await textOf(root, rel)) ?? '') === null ? [] : [rel]))))
    return known.flat()
  }
  const forget = (root: string, rel: string): void => {
    forgetUndo(storeOf(root), rel)
    updates.emit('change', { root })
  }
  return {
    call: {
      choose: (root: string, part: Part, on: boolean): Promise<void> => updates.choose(app.workspaces.get(root).root, part, on),
      /** Puts a contract or a screen back as it was before Cosmo changed it. */
      async undo(root: string, part: Part, rel: string): Promise<void> {
        const store = storeOf(root)
        const now = (await textOf(root, rel)) ?? ''
        const before = undoOf(store, rel, now)
        if (before !== null) writeText(store, app.workspaces.get(root).root, { part, rel }, before, now)
        if (part === 'screens') app.workspaces.get(root).ws.events.bump('design', ['.cosmo/ui'])
        forget(root, rel)
      },
      /** The user has seen what was changed. */
      seen: (root: string, rel: string): void => forget(root, rel)
    },
    live: {
      choices: snapshot<string, UpdateChoices>((root) => updates.choices(root), (key, changed) => updates.on('change', ({ root }) => root === key && changed())),
      state: snapshot<string, UpdateState>(async (root) => ({ running: updates.isRunning(root), undoable: await canUndo(root) }), (key, changed) => {
        const stops = [
          updates.on('change', ({ root }) => root === key && changed()),
          app.workspaces.get(key).ws.events.on('change', ({ domain }) => domain === 'design' && changed())
        ]
        return () => stops.forEach((stop) => stop())
      })
    }
  }
}
