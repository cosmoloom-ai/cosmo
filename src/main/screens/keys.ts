import type { WebContents } from 'electron'
import { chordId, parseChord, pressId } from '../../shared/chord'
import { CHANNEL } from '../../shared/ipc'
import { SCREEN_SCHEME, type ScreenKey } from '../../shared/screens'
import { SHORTCUTS } from '../../shared/shortcuts'
import type { KeyBindings } from '../keys'

const MAC = process.platform === 'darwin'
const NUMBERS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].flatMap((n) => [parseChord(`Mod+${n}`), parseChord(MAC ? `Ctrl+${n}` : `Alt+${n}`)])

/** The keys that do something in the whole window; those of a terminal or of tabs mean nothing in a screen. */
let ours = new Set<string>()

export function followShortcuts(keys: KeyBindings): void {
  const read = (): void => {
    const chords = [...SHORTCUTS.flatMap((shortcut) => ('context' in shortcut ? [] : keys.chordsOf(shortcut.id))), ...keys.get().custom.map(({ chord }) => chord), ...NUMBERS]
    ours = new Set(chords.map((chord) => chordId(chord, MAC)))
  }
  read()
  keys.on('change', read)
}

/**
 * While the keyboard is in a designed screen, its page gets the keys and the window hears nothing: the app's shortcuts would be dead.
 * They are told to the window from here, and nobody else gets them: the menu bar would run them a second time. The page itself is not
 * asked: it is an agent's, and could make them up.
 */
export function forwardKeys(contents: WebContents): void {
  contents.on('before-input-event', (event, { type, key, code, control, meta, alt, shift, isAutoRepeat }) => {
    if (type !== 'keyDown' || !contents.focusedFrame?.url.startsWith(`${SCREEN_SCHEME}:`)) return
    const press = { key, code, ctrlKey: control, metaKey: meta, altKey: alt, shiftKey: shift }
    const id = pressId(press)
    if (id === null || !ours.has(id)) return
    event.preventDefault()
    const payload: ScreenKey = { ...press, repeat: isAutoRepeat }
    contents.send(CHANNEL.command, { id: 'keys.press', payload })
  })
}
