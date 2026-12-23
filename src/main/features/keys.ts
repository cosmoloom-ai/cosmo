import fs from 'node:fs'
import path from 'node:path'
import { shell } from 'electron'
import * as home from '../../core/home'
import * as keybindings from '../../core/keybindings'
import type { CustomCommand } from '../../core/keybindings'
import { watchFile } from '../../core/session/watch_file'
import type { Chord } from '../../shared/chord'
import type { KeyFile } from '../../shared/settings'
import type { CommandId } from '../../shared/shortcuts'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** The user's shortcuts (`keybindings.json`): changing them, and what is wrong in the file. */
export const keysFeature = ({ keys }: App) => {
  const change = <T>(edit: () => T): T => {
    const result = edit()
    keys.reload()
    return result
  }
  return {
    call: {
      /** Gives a command exactly these keys; `null`: its own again. */
      set: (id: CommandId, chords: Chord[] | null): void => change(() => keybindings.set(id, chords)),
      /** Every command's own keys again. Returns where the old file is kept; null when there was none. */
      resetAll(): string | null {
        const kept = change(() => keybindings.resetAll())
        return kept && home.short(kept)
      },
      /** Puts `next` in the place of one of the user's own commands: without `before` it is new, without `next` the old one goes. */
      setCommand: (before: CustomCommand | null, next: CustomCommand | null): void => change(() => keybindings.setCommand(before, next)),
      reveal(): void {
        const file = keybindings.path()
        if (fs.existsSync(file)) shell.showItemInFolder(file)
        else void shell.openPath(path.dirname(file))
      }
    },
    live: {
      /** While it is shown, what an editor writes to the file counts at once. */
      file: snapshot<'all', KeyFile>(() => keys.details(), (_key, changed) => {
        const ends = [keys.on('change', changed), watchFile(keybindings.path(), () => keys.reload())]
        return () => ends.forEach((end) => end())
      })
    }
  }
}
