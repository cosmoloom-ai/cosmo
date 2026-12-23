import { codeOf, type KeySpec, type Modifier, numbersFrom, typed, unknownKey } from './keys'

/** Keys as Windows takes them. */

const MODIFIERS: Record<Modifier, number> = { ctrl: 0x11, alt: 0x12, shift: 0x10, meta: 0x5b }

/** The keys right of the letters: without this mark Windows takes them for those of the number block, which Shift changes. */
const EXTENDED = new Set(['insert', 'delete', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown'])

const CODES: Record<string, number> = {
  return: 0x0d, tab: 0x09, escape: 0x1b, backspace: 0x08, delete: 0x2e, insert: 0x2d, space: 0x20, up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22
}
const FUNCTION_KEYS = numbersFrom(0x70, 24)

/** One key going down or up, as Windows' `KEYBDINPUT` has it. */
export interface Stroke {
  /** Virtual key; 0 for a character. */
  key: number
  /** The character (UTF-16). */
  scan: number
  flags: number
}

const KEY_EXTENDED = 1
const KEY_UP = 2
const KEY_CHARACTER = 4

export function keyCode(key: string): number {
  const code = /^[a-z0-9]$/.test(key) ? key.toUpperCase().charCodeAt(0) : codeOf(key, CODES, FUNCTION_KEYS)
  if (code === null) throw unknownKey(key)
  return code
}

/** Press a key: its modifiers down, the key, the modifiers up again. */
export function press({ modifiers, key }: KeySpec): Stroke[] {
  const stroke = (code: number, flags: number): Stroke => ({ key: code, scan: 0, flags })
  const extended = EXTENDED.has(key) ? KEY_EXTENDED : 0
  const code = keyCode(key)
  const held = modifiers.map((m) => MODIFIERS[m])
  return [
    ...held.map((m) => stroke(m, 0)),
    stroke(code, extended),
    stroke(code, extended | KEY_UP),
    ...held.reverse().map((m) => stroke(m, KEY_UP))
  ]
}

/** Type text as characters, whatever the keyboard. */
export const typeText = (text: string): Stroke[] =>
  typed(text).flatMap((part) => ('key' in part ? press({ modifiers: [], key: part.key }) : part.text.split('').flatMap(character)))

const character = (c: string): Stroke[] => [KEY_CHARACTER, KEY_CHARACTER | KEY_UP].map((flags) => ({ key: 0, scan: c.charCodeAt(0), flags }))
