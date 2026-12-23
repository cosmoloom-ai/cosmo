import { MethodError } from '../control_messages'
import type { Vt } from '../vt'
import { invalid } from './errors'

/** One key press: the name the terminal encoder knows, the text it types (none for chords and named keys), its modifiers. */
export interface KeyPress {
  key: string
  text: string | null
  shift: boolean
  ctrl: boolean
  alt: boolean
}

/** Keys that type nothing themselves, by every name they go by. */
const NAMES = ['enter', 'escape', 'tab', 'backspace', 'left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown', 'insert', 'delete']
const NAMED = new Map([
  ...NAMES.map((name) => [name, name] as const),
  ['return', 'enter'],
  ['esc', 'escape'],
  ['bs', 'backspace'],
  ['page_up', 'pageup'],
  ['page_down', 'pagedown'],
  ['ins', 'insert'],
  ['del', 'delete']
])

const PUNCTUATION = new Map([
  ['space', ' '],
  ['minus', '-'],
  ['plus', '+'],
  ['comma', ','],
  ['period', '.'],
  ['slash', '/'],
  ['backslash', '\\'],
  ['quote', "'"],
  ['double_quote', '"'],
  ['double-quote', '"'],
  ['semicolon', ';'],
  ['colon', ':'],
  ['percent', '%'],
  ['ampersand', '&'],
  ['backtick', '`']
])

const MODIFIERS = new Map<string, 'ctrl' | 'alt' | 'shift'>([
  ['ctrl', 'ctrl'],
  ['control', 'ctrl'],
  ['alt', 'alt'],
  ['option', 'alt'],
  ['meta', 'alt'],
  ['shift', 'shift']
])

/**
 * A key name: modifiers joined with `+` to a key (`enter`, `esc`, arrows, `f1`–`f24`, named punctuation, `space`, or one
 * character; an uppercase letter means shift). `C-c` is `ctrl+c`. `null`: not a key.
 */
export function parseKey(name: string): KeyPress | null {
  const s = /^\s*c-c\s*$/i.test(name) ? 'ctrl+c' : name.trim()
  // The last word is the key; `ctrl++` and `+` mean the plus key.
  const words = (s === '+' ? 'plus' : s.replace(/\+\+$/, '+plus')).split('+').map((w) => w.trim())
  const key = plainKey(words.pop()!)
  if (!key) return null
  const press: KeyPress = { ...key, shift: /^[A-Z]$/.test(key.text ?? ''), ctrl: false, alt: false }
  for (const word of words) {
    const modifier = MODIFIERS.get(word.toLowerCase())
    if (!modifier) return null
    press[modifier] = true
  }
  // A chord's bytes come from the encoder, not from its text.
  if (press.ctrl || press.alt) press.text = null
  return press
}

function plainKey(word: string): { key: string; text: string | null } | null {
  const lower = word.toLowerCase()
  const named = NAMED.get(lower) ?? /^f([1-9]|1\d|2[0-4])$/.exec(lower)?.[0]
  if (named) return { key: named, text: null }
  const text = PUNCTUATION.get(lower) ?? word
  if ([...text].length !== 1) return null
  return { key: text === ' ' ? 'space' : text.replace(/[A-Z]/, (c) => c.toLowerCase()), text }
}

/** Every key is checked before any is pressed. */
export function parseKeys(keys: string[]): KeyPress[] {
  if (!keys.length) throw invalid('`keys` is required')
  return keys.map((k) => {
    const press = parseKey(k)
    if (!press) throw new MethodError('invalid_key', `unknown key \`${k}\``)
    return press
  })
}

/** The `keys` parameter as strings (one string or a list). */
export const keysParam = (raw: unknown): string[] => [raw].flat().filter((k) => typeof k === 'string')

/** The bytes for `keys` in the terminal's current keyboard modes. */
export const encodeKeys = (vt: Vt, keys: KeyPress[]): Uint8Array =>
  Buffer.concat(keys.map(({ key, text, shift, ctrl, alt }) => vt.encodeKey(key, text, { shift, ctrl, alt, super_key: false })))
