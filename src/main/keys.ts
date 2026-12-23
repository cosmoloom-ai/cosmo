import * as home from '../core/home'
import { reasonText } from '../core/i18n'
import * as keybindings from '../core/keybindings'
import { Emitter } from '../core/util/emitter'
import { type Chord } from '../shared/chord'
import type { Keys } from '../shared/app'
import type { KeyFile } from '../shared/settings'
import { type CommandId, defaultChords, isCommand, SHORTCUTS } from '../shared/shortcuts'

const MAC = process.platform === 'darwin'

/** The user's own shortcuts (`keybindings.json`). */
export class KeyBindings extends Emitter<{ change: void }> {
  private file = keybindings.load(isCommand)

  /** As a window needs them. */
  get(): Keys {
    return { chords: this.file.chords, custom: this.file.commands.map(({ chord, command, description }) => ({ chord, label: description || command })) }
  }

  chordsOf(id: CommandId): readonly Chord[] {
    return this.file.chords[id] ?? defaultChords(SHORTCUTS.find((shortcut) => shortcut.id === id)!, MAC)
  }

  /** For the page about shortcuts. */
  details(): KeyFile {
    return { problems: this.file.diagnostics.map((one) => ({ ...one, message: reasonText(one.message) })), commands: this.file.commands, shown: home.short(keybindings.path()) }
  }

  /** What is wrong in the file. */
  problems(): string[] {
    return this.file.diagnostics.map(({ message }) => `${keybindings.FILE}: ${reasonText(message)}`)
  }

  reload(): void {
    this.file = keybindings.load(isCommand)
    this.emit('change')
  }
}
