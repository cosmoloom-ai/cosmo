import type { Input, WebContents } from 'electron'
import { chordId, parseChord, pressId } from '../../shared/chord'
import { CHANNEL } from '../../shared/ipc'
import type { ScreenKey } from '../../shared/screens'
import { SHORTCUTS } from '../../shared/shortcuts'
import type { KeyBindings } from '../keys'

const MAC = process.platform === 'darwin'
/** Editing keys are the page's, whatever they mean elsewhere in Cosmo. */
const EDITING = new Set(['Mod+A', 'Mod+C', 'Mod+V', 'Mod+Shift+V', 'Mod+X', 'Mod+Y', 'Mod+Z', 'Mod+Shift+Z'].map((text) => chordId(parseChord(text), MAC)))
/** Keys a list of its own has in the window (the workspaces and sessions by number), which no table names. */
const NUMBERS = Array.from({ length: 9 }, (_, i) => [`Mod+${i + 1}`, `${MAC ? 'Ctrl' : 'Alt'}+${i + 1}`]).flat().map((text) => chordId(parseChord(text), MAC))

/** The keys the window wants to have although a page of the browser has the keyboard. */
export class PageKeys {
  private wanted: ReadonlySet<string>

  constructor(private readonly keys: KeyBindings) {
    this.wanted = this.read()
    keys.on('change', () => (this.wanted = this.read()))
  }

  private read(): ReadonlySet<string> {
    const own = SHORTCUTS.filter((shortcut) => !('context' in shortcut) || shortcut.context === 'browser').flatMap(({ id }) => this.keys.chordsOf(id))
    const ids = [...own, ...this.keys.get().custom.map(({ chord }) => chord)].map((chord) => chordId(chord, MAC))
    return new Set([...ids, ...NUMBERS].filter((id) => !EDITING.has(id)))
  }

  /** Whether the window takes this key press; it hears of it then, as if it had the keyboard itself. */
  take(input: Input, window: WebContents): boolean {
    if (input.type !== 'keyDown') return false
    const press: ScreenKey = { key: input.key, code: input.code, ctrlKey: input.control, metaKey: input.meta, altKey: input.alt, shiftKey: input.shift, repeat: input.isAutoRepeat }
    const id = pressId(press)
    if (id === null || !this.wanted.has(id)) return false
    window.send(CHANNEL.command, { id: 'keys.press', payload: press })
    return true
  }
}
