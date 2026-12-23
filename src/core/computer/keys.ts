import { MethodError } from '../control_messages'
import type { System } from './desktop'

/** Keys as an agent writes them (`CmdOrCtrl+Shift+A`), and which of them it may not press. Each system sends them in its own way. */

const invalid = (message: string): MethodError => new MethodError('invalid_argument', message)

/** `meta`: the Windows key, Command, or Super. */
export type Modifier = 'ctrl' | 'alt' | 'shift' | 'meta'

const MODIFIER_NAMES: Record<string, Modifier> = {
  ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', meta: 'meta', super: 'meta', win: 'meta', cmd: 'meta', command: 'meta'
}
/** Command on macOS, Ctrl elsewhere. */
const MAIN_MODIFIER = new Set(['cmdorctrl', 'commandorcontrol'])

const SAME_KEY: Record<string, string> = {
  esc: 'escape', enter: 'return', del: 'delete', arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right'
}

export interface KeySpec {
  modifiers: Modifier[]
  /** Lower case: `a`, `return`, `f4`, `escape`. */
  key: string
}

export function parseKey(spec: string, system: System): KeySpec {
  const parts = spec.split('+').map((part) => part.trim().toLowerCase())
  const key = parts.pop()
  if (!key) throw invalid(`no key in \`${spec}\``)
  const modifiers = parts.map((name): Modifier => {
    if (MAIN_MODIFIER.has(name)) return system === 'macos' ? 'meta' : 'ctrl'
    if (!Object.hasOwn(MODIFIER_NAMES, name)) throw invalid(`unknown modifier \`${name}\``)
    return MODIFIER_NAMES[name]!
  })
  return { modifiers: [...new Set(modifiers)], key: Object.hasOwn(SAME_KEY, key) ? SAME_KEY[key]! : key }
}

/** Shortcuts that would end the user's work, and what they do. */
const BLOCKED: Record<System, [modifiers: Modifier[], key: string, effect: string][]> = {
  windows: [
    [['alt'], 'f4', 'close the app'],
    [['meta'], 'l', 'lock Windows'],
    [['ctrl', 'shift'], 'escape', 'open Task Manager']
  ],
  macos: [
    [['meta'], 'q', 'close the app'],
    [['meta', 'alt'], 'escape', 'open Force Quit'],
    [['meta', 'ctrl'], 'q', 'lock the screen'],
    [['meta', 'shift'], 'q', 'log the user out'],
    [['meta', 'shift', 'alt'], 'q', 'log the user out']
  ],
  linux: [
    [['alt'], 'f4', 'close the app'],
    [['ctrl'], 'q', 'close the app'],
    [['meta'], 'l', 'lock the screen'],
    [['ctrl', 'alt'], 'delete', 'log the user out'],
    [['ctrl', 'alt'], 'backspace', 'end the session']
  ]
}

/** A key an agent may press; those of the system only when the user asked for it. */
export function checkKey(spec: string, allowSystem: boolean, system: System): KeySpec {
  const pressed = parseKey(spec, system)
  const same = (modifiers: Modifier[]): boolean => modifiers.length === pressed.modifiers.length && modifiers.every((m) => pressed.modifiers.includes(m))
  const blocked = BLOCKED[system].find(([modifiers, key]) => key === pressed.key && same(modifiers))
  if (blocked && !allowSystem) {
    throw new MethodError('system_shortcut_blocked', `${spec} would ${blocked[2]}; pass --allow-system-shortcut only if the user asked for it`)
  }
  return pressed
}

/** The number a system has for a key: by its name, or for `f1` and on from a list or the first one's number. */
export function codeOf(key: string, names: Record<string, number>, functionKeys: readonly number[]): number | null {
  if (Object.hasOwn(names, key)) return names[key]!
  return functionKeys[Number(/^f(\d{1,2})$/.exec(key)?.[1]) - 1] ?? null
}

/** `count` numbers from `first` on. */
export const numbersFrom = (first: number, count: number): number[] => Array.from({ length: count }, (_, i) => first + i)

export const unknownKey = (key: string): MethodError => invalid(`unknown key \`${key}\``)

/** Text to type in parts: characters as they are, line breaks and tabs as their keys. */
export function typed(text: string): ({ text: string } | { key: 'return' | 'tab' })[] {
  return text.split(/(\r\n|[\r\n\t])/).filter(Boolean).map((part) => (part === '\t' ? { key: 'tab' } : /^[\r\n]/.test(part) ? { key: 'return' } : { text: part }))
}
