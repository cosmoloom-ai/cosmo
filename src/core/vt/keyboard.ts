import type { IModes, IParser } from '@xterm/headless'

/** Keys and pastes as the bytes a program asked for. No Node here: the window uses it as well. */

/** Modifier keys held with a key. */
export interface Mods {
  shift: boolean
  ctrl: boolean
  alt: boolean
  super_key: boolean
}

/** What the program asked of the keyboard. */
export interface KeyModes {
  /** Arrow keys as `ESC O A` (DECCKM). */
  appCursor: boolean
  /** xterm's modifyOtherKeys at level 2: every chord as `CSI 27 ; mods ; code ~`. */
  otherKeys: boolean
  /** The kitty keyboard protocol's flags; 0: legacy keys. */
  kitty: number
  /** Windows' ConPTY takes key events with their modifiers. */
  win32: boolean
}

const KITTY = { events: 2, alternates: 4, all: 8, text: 16 }

/** The end of the sequence of a key without text: `CSI 1 ; mods <letter>`, or `CSI <number> ; mods ~`. */
const LETTER: Record<string, string> = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F', f1: 'P', f2: 'Q', f4: 'S' }
const NUMBER: Record<string, number> = {
  insert: 2, delete: 3, pageup: 5, pagedown: 6, f3: 13, f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24, f13: 25, f14: 26,
  f15: 28, f16: 29, f17: 31, f18: 32, f19: 33, f20: 34, f21: 42, f22: 43, f23: 44, f24: 45
}
/** Keys that send a control character. */
const CONTROL: Record<string, number> = { backspace: 127, tab: 9, enter: 13, escape: 27 }

/** What a US keyboard types without and with Shift. */
const PLAIN = "`1234567890-=[]\\;',./ "
const SHIFTED = '~!@#$%^&*()_+{}|:"<>? '

const hex = (code: number): string => String.fromCharCode(code)
const isLetter = (char: string): boolean => /^[a-z]$/i.test(char)

/** xterm's modifier number. */
const modNumber = (m: Mods): number => 1 + (m.shift ? 1 : 0) + (m.alt ? 2 : 0) + (m.ctrl ? 4 : 0) + (m.super_key ? 8 : 0)

/** The character key `name` types without Shift; null for a key that types nothing. */
function baseChar(name: string): string | null {
  if (name === 'space') return ' '
  if ([...name].length !== 1) return null
  if (isLetter(name)) return name.toLowerCase()
  const at = SHIFTED.indexOf(name)
  return at < 0 ? name : PLAIN[at]!
}

function shiftedChar(base: string): string {
  const at = PLAIN.indexOf(base)
  return at < 0 ? base.toUpperCase() : SHIFTED[at]!
}

/**
 * The bytes (as text) of one key press. `key` is a key's name (`enter`, `pageup`, `f5`, or the character on it), `text` what
 * it typed, if anything. `optionTypes`: Alt is macOS' Option and types characters.
 */
export function encodeKey(key: string, text: string | null, mods: Mods, modes: KeyModes, optionTypes: boolean): string {
  const typed = text && !/\p{Cc}/u.test(text) ? text : null
  if (modes.kitty) return kitty(key, typed, mods, modes.kitty, optionTypes)
  if (modes.win32) {
    const event = win32(key, mods)
    if (event) return event
  }
  const m = modNumber(mods)
  if (key in LETTER) {
    // F1 to F4 always start with `ESC O` when no modifier is held.
    const intro = modes.appCursor || key.startsWith('f') ? '\x1bO' : '\x1b['
    return m === 1 ? intro + LETTER[key] : `\x1b[1;${m}${LETTER[key]}`
  }
  if (key === 'f3' && m === 1) return '\x1bOR'
  if (key in NUMBER) return m === 1 ? `\x1b[${NUMBER[key]}~` : `\x1b[${NUMBER[key]};${m}~`
  if (key in CONTROL) return control(key, mods, modes.otherKeys)
  return character(key, typed, mods, modes.otherKeys, optionTypes)
}

function control(key: string, mods: Mods, otherKeys: boolean): string {
  const code = CONTROL[key]!
  const m = modNumber(mods)
  const onlyCtrl = m === 5
  if (key === 'backspace' && (!otherKeys || onlyCtrl || m === 1)) return (mods.alt ? '\x1b' : '') + (mods.ctrl ? '\b' : '\x7f')
  if (m === 1) return hex(code)
  if (!otherKeys && m === 3) return `\x1b${hex(code)}`
  if (!otherKeys && m === 2 && key === 'tab') return '\x1b[Z'
  return `\x1b[27;${m};${code}~`
}

/** Did Alt go into the text (`@` on a German Mac, `ä`) instead of being held as a modifier? */
const altTypes = (typed: string | null, mods: Mods, optionTypes: boolean): boolean =>
  mods.alt && typed !== null && (optionTypes || /[^\x00-\x7f]/.test(typed))

/** A key that types a character, without the kitty protocol. */
function character(key: string, typed: string | null, mods: Mods, otherKeys: boolean, optionTypes: boolean): string {
  const base = baseChar(key)
  const text = typed ?? (base && mods.shift ? shiftedChar(base) : base)
  if (text === null) return ''
  const alt = mods.alt && !altTypes(typed, mods, optionTypes)
  const held = { ...mods, alt }
  const code = text.codePointAt(0)!
  const single = [...text].length === 1

  if (otherKeys && single && modNumber(held) > 1) {
    const chord = alt || held.ctrl || held.super_key
    if (chord || code === 32 || (code >= 0x40 && code <= 0x7f)) return `\x1b[27;${modNumber(held)};${code}~`
  }
  if (mods.ctrl && single && !mods.super_key) {
    const byte = controlByte(text) ?? (text.length === 1 && code < 128 ? null : base && controlByte(base))
    if (byte) return (alt ? '\x1b' : '') + byte
    const char = text.toLowerCase()
    return `\x1b[${char.codePointAt(0)};${modNumber({ ...held, shift: mods.shift && char === base })}u`
  }
  if (alt) return `\x1b${text}`
  // Command chords type nothing on a Mac.
  return mods.super_key && optionTypes ? '' : text
}

const CONTROL_BYTES: Record<string, string> = {
  ' ': '\0', '2': '\0', '@': '\0', '3': '\x1b', '[': '\x1b', '4': '\x1c', '\\': '\x1c', '5': '\x1d', ']': '\x1d', '6': '\x1e', '^': '\x1e', '~': '\x1e',
  '7': '\x1f', '/': '\x1f', '-': '\x1f', '_': '\x1f', '8': '\x7f', '?': '\x7f', '0': '0', '1': '1', '9': '9'
}

/** The control character of Ctrl with `char` (Shift or not). */
const controlByte = (char: string): string | null => (isLetter(char) ? hex(char.toLowerCase().charCodeAt(0) & 31) : (CONTROL_BYTES[char] ?? null))

/** The kitty protocol's number and final letter of a key. */
function kittyKey(key: string, base: string | null): [number, string] | null {
  if (key in CONTROL) return [CONTROL[key]!, 'u']
  if (key in LETTER) return [1, LETTER[key]!]
  const high = /^f(1[3-9]|2[0-4])$/.exec(key)
  if (high) return [57_376 + Number(high[1]) - 13, 'u']
  if (key in NUMBER) return [NUMBER[key]!, '~']
  return base === null ? null : [base.codePointAt(0)!, 'u']
}

function kitty(key: string, typed: string | null, mods: Mods, flags: number, optionTypes: boolean): string {
  const base = baseChar(key)
  const entry = kittyKey(key, base)
  if (!entry) return typed ?? ''
  const typesAlt = altTypes(typed, mods, optionTypes)
  const chord = mods.ctrl || mods.super_key || (mods.alt && !typesAlt)
  if (!(flags & KITTY.all) && !chord) {
    if (typed) return typed
    // Still typeable after a program crashed with the protocol on.
    if (!mods.shift && key !== 'escape' && key in CONTROL) return hex(CONTROL[key]!)
  }
  const [code, final] = entry
  const m = modNumber(mods)
  if (final !== 'u' && final !== '~') {
    if (flags & KITTY.events) return `\x1b[1;${m}:1${final}`
    return m > 1 ? `\x1b[1;${m}${final}` : `\x1b[${final}`
  }
  const upper = mods.shift && base ? (typed ?? shiftedChar(base)).codePointAt(0)! : code
  const alternate = flags & KITTY.alternates && upper !== code ? `:${upper}` : ''
  const text = flags & KITTY.text && !chord && typed ? [...typed].map((c) => c.codePointAt(0)).join(':') : ''
  return `\x1b[${code}${alternate}${m > 1 ? `;${m}` : text && ';'}${text && `;${text}`}${final}`
}

/** Escape, and Enter with a modifier, as Windows key events (pressed, released): ConPTY would lose the modifier. */
function win32(key: string, mods: Mods): string | null {
  const bare = !mods.shift && !mods.ctrl && !mods.alt
  let event: string
  if (key === 'escape') event = '27;1;27'
  else if (key === '[' && mods.ctrl && !mods.alt && !mods.shift) return win32('escape', { ...mods, ctrl: false })
  else if (key === 'enter' && !bare) event = `13;28;${mods.ctrl ? 10 : 13}`
  else return null
  // dwControlKeyState: SHIFT_PRESSED, LEFT_CTRL_PRESSED, LEFT_ALT_PRESSED.
  const state = (mods.shift ? 0x10 : 0) + (mods.ctrl ? 0x08 : 0) + (mods.alt ? 0x02 : 0)
  return `\x1b[${event};1;${state};1_\x1b[${event};0;${state};1_`
}

/** Control characters that would act on a terminal or end the paste early. */
const PASTE_CONTROL = /[\x00\x08\x05\x04\x1b\x7f\x03\x1c\x15\x1a\x11\x13\x17\x16\x12\x0f]/g

/** Pasted text the way the program takes it: bracketed, or with line breaks as Return. */
export function encodePaste(text: string, bracketed: boolean): string {
  const safe = text.replace(PASTE_CONTROL, ' ')
  return bracketed ? `\x1b[200~${safe}\x1b[201~` : safe.replace(/\r?\n/g, '\r')
}

/** The part of a terminal (headless or in a window) the keyboard follows. */
export interface KeyboardTerminal {
  readonly parser: IParser
  readonly modes: IModes
  readonly buffer: { readonly active: { readonly type: 'normal' | 'alternate' } }
}

/** Most kitty flags kept on a screen's stack. */
const KITTY_STACK = 8

/** Follows what programs ask of the keyboard and xterm does not keep. */
export class Keyboard {
  private otherKeys = false
  private win32 = false
  /** The kitty flags in use and those pushed under them, for the main and the alternate screen. */
  private kitty = { normal: [0], alternate: [0] }

  constructor(private readonly terminal: KeyboardTerminal) {
    const { parser } = terminal
    // Handlers that return false let xterm see the sequence too.
    const windows = (on: boolean) => (params: (number | number[])[]) => {
      if (params.includes(9001)) this.win32 = on
      return false
    }
    parser.registerCsiHandler({ prefix: '?', final: 'h' }, windows(true))
    parser.registerCsiHandler({ prefix: '?', final: 'l' }, windows(false))
    parser.registerCsiHandler({ prefix: '>', final: 'm' }, ([resource, value]) => {
      if (resource === 4 || !resource) this.otherKeys = resource === 4 && value === 2
      return true
    })
    parser.registerCsiHandler({ prefix: '>', final: 'u' }, ([flags]) => {
      const stack = this.stack
      stack.push(first(flags))
      if (stack.length > KITTY_STACK) stack.shift()
      return true
    })
    parser.registerCsiHandler({ prefix: '<', final: 'u' }, ([count]) => {
      const stack = this.stack
      stack.length = Math.max(stack.length - Math.max(first(count), 1), 0)
      if (!stack.length) stack.push(0)
      return true
    })
    parser.registerCsiHandler({ prefix: '=', final: 'u' }, ([flags, how]) => {
      const stack = this.stack
      const [now, set] = [stack.pop()!, first(flags)]
      stack.push(how === 2 ? now | set : how === 3 ? now & ~set : set)
      return true
    })
    parser.registerEscHandler({ final: 'c' }, () => {
      this.reset()
      return false
    })
  }

  private get stack(): number[] {
    return this.kitty[this.terminal.buffer.active.type]
  }

  private reset(): void {
    this.otherKeys = this.win32 = false
    this.kitty = { normal: [0], alternate: [0] }
  }

  get modes(): KeyModes {
    return { appCursor: this.terminal.modes.applicationCursorKeysMode, otherKeys: this.otherKeys, kitty: this.stack.at(-1)!, win32: this.win32 }
  }

  /** The sequences that bring a fresh terminal's keyboard to this state on screen `type`. */
  restore(type: 'normal' | 'alternate'): string {
    const [bottom, ...pushed] = this.kitty[type]
    return (bottom ? `\x1b[=${bottom}u` : '') + pushed.map((flags) => `\x1b[>${flags}u`).join('')
  }

  /** The same for what is not kept per screen. */
  restoreModes(): string {
    return (this.win32 ? '\x1b[?9001h' : '') + (this.otherKeys ? '\x1b[>4;2m' : '')
  }

  encode(key: string, text: string | null, mods: Mods, optionTypes: boolean): string {
    return encodeKey(key, text, mods, this.modes, optionTypes)
  }
}

const first = (param: number | number[] | undefined): number => (Array.isArray(param) ? (param[0] ?? 0) : (param ?? 0))
