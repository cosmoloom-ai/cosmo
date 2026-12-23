import type { Mods } from '../../../../core/vt/keyboard'

export interface Press {
  /** The key as the core names it: `up`, `f5`, or the character on it. */
  key: string
  /** What it types; null: nothing. */
  text: string | null
  mods: Mods
}

const NAMES: Record<string, string> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', PageUp: 'pageup', PageDown: 'pagedown', Home: 'home', End: 'end', Insert: 'insert', Delete: 'delete',
  Enter: 'enter', Tab: 'tab', Escape: 'escape', Backspace: 'backspace', ' ': 'space'
}

/** What each key types without modifiers on the user's keyboard, by its place (`KeyA`): what Option changes is found through it. */
let layout: ReadonlyMap<string, string> | null = null
void (navigator as { keyboard?: { getLayoutMap(): Promise<ReadonlyMap<string, string>> } }).keyboard?.getLayoutMap().then((map) => (layout = map), () => {})

const letterAt = (code: string): string | null => /^Key([A-Z])$/.exec(code)?.[1]!.toLowerCase() ?? null

/** A key press in the core's words; null for one that belongs to the browser: a modifier alone, a dead key, a word an input method composes. */
export function readPress(event: KeyboardEvent, mac: boolean, optionIsAlt: boolean): Press | null {
  if (event.isComposing || event.keyCode === 229) return null
  const { key, code, shiftKey: shift } = event
  // AltGr types a character: Windows says so with Ctrl and Alt.
  const altGr = event.getModifierState('AltGraph')
  const mods: Mods = { shift, ctrl: event.ctrlKey && !altGr, alt: event.altKey && !altGr, super_key: event.metaKey }
  const named = NAMES[key] ?? (/^F\d+$/.test(key) ? key.toLowerCase() : null)
  if (named) return { key: named, text: key === ' ' ? ' ' : null, mods }
  if (mac && mods.alt && optionIsAlt) {
    const plain = layout?.get(code) ?? letterAt(code)
    return plain ? { key: plain, text: null, mods } : null
  }
  if ([...key].length !== 1) return null
  // Ctrl+С on a Cyrillic keyboard is Ctrl+C: programs know Latin letters only.
  const latin = mods.ctrl || mods.alt ? /[^\x00-\x7f]/.test(key) && !(mac && mods.alt) && letterAt(code) : null
  return { key: latin || key, text: latin ? null : key, mods }
}

/** Keys of macOS for moving in a line, as every shell knows them: to its start, to its end, all before the cursor deleted. */
export const LINE_KEYS: Record<string, string> = { ArrowLeft: '\x01', ArrowRight: '\x05', Backspace: '\x15' }
