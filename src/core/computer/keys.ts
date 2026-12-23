import { MethodError } from '../control_messages'

/** Keys for Windows: from what an agent writes (`CmdOrCtrl+Shift+A`) to the strokes that go to the system. */

const invalid = (message: string): MethodError => new MethodError('invalid_argument', message)

const MODIFIERS = { ctrl: 0x11, alt: 0x12, shift: 0x10, win: 0x5b } as const
type Modifier = keyof typeof MODIFIERS

const MODIFIER_NAMES: Record<string, Modifier> = {
  ctrl: 'ctrl', control: 'ctrl', cmdorctrl: 'ctrl', commandorcontrol: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', meta: 'win', super: 'win',
  win: 'win', cmd: 'win', command: 'win'
}

const SAME_KEY: Record<string, string> = {
  esc: 'escape', enter: 'return', del: 'delete', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right'
}

/** The keys right of the letters: without this mark Windows takes them for those of the number block, which Shift changes. */
const EXTENDED = new Set(['insert', 'delete', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown'])

const CODES: Record<string, number> = {
  return: 0x0d, tab: 0x09, escape: 0x1b, backspace: 0x08, delete: 0x2e, insert: 0x2d, space: 0x20, up: 0x26, down: 0x28, left: 0x25, right: 0x27,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22
}

export interface KeySpec {
  modifiers: Modifier[]
  /** Lower case: `a`, `return`, `f4`, `escape`. */
  key: string
}

export function parseKey(spec: string): KeySpec {
  const parts = spec.split('+').map((part) => part.trim().toLowerCase())
  const key = parts.pop()
  if (!key) throw invalid(`no key in \`${spec}\``)
  const modifiers = parts.map((name) => {
    if (!Object.hasOwn(MODIFIER_NAMES, name)) throw invalid(`unknown modifier \`${name}\``)
    return MODIFIER_NAMES[name]!
  })
  return { modifiers: [...new Set(modifiers)], key: Object.hasOwn(SAME_KEY, key) ? SAME_KEY[key]! : key }
}

/** Shortcuts that would end the user's work, and what they do. */
const BLOCKED: [modifiers: Modifier[], key: string, effect: string][] = [
  [['alt'], 'f4', 'close the app'],
  [['win'], 'l', 'lock Windows'],
  [['ctrl', 'shift'], 'escape', 'open Task Manager']
]

/** A key an agent may press; those of the system only when the user asked for it. */
export function checkKey(spec: string, allowSystem: boolean): KeySpec {
  const pressed = parseKey(spec)
  const same = (modifiers: Modifier[]): boolean => modifiers.length === pressed.modifiers.length && modifiers.every((m) => pressed.modifiers.includes(m))
  const blocked = BLOCKED.find(([modifiers, key]) => key === pressed.key && same(modifiers))
  if (blocked && !allowSystem) {
    throw new MethodError('system_shortcut_blocked', `${spec} would ${blocked[2]}; pass --allow-system-shortcut only if the user asked for it`)
  }
  return pressed
}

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
  if (Object.hasOwn(CODES, key)) return CODES[key]!
  if (/^[a-z0-9]$/.test(key)) return key.toUpperCase().charCodeAt(0)
  const f = Number(/^f(\d{1,2})$/.exec(key)?.[1])
  if (f >= 1 && f <= 24) return 0x70 + f - 1
  throw invalid(`unknown key \`${key}\``)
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

/** Type text as characters, whatever the keyboard; line breaks and tabs as their keys. */
export function typeText(text: string): Stroke[] {
  return text.replaceAll('\r\n', '\n').split('').flatMap((c): Stroke[] => {
    if (/[\r\n]/.test(c)) return press({ modifiers: [], key: 'return' })
    if (c === '\t') return press({ modifiers: [], key: 'tab' })
    const scan = c.charCodeAt(0)
    return [KEY_CHARACTER, KEY_CHARACTER | KEY_UP].map((flags) => ({ key: 0, scan, flags }))
  })
}
