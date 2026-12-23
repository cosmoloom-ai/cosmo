/** One key with its modifiers, as shortcuts are written in `keybindings.json` (`Mod+Shift+K`). */
export interface Chord {
  /** The platform's main modifier: Cmd on macOS, Ctrl elsewhere. */
  primary: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  /** Cmd, Super or Win, spelled out. */
  cmd: boolean
  /** Lower case: `k`, `up`, `,`, `f5`, `enter`… */
  key: string
}

/** What a key press says about itself (a DOM `KeyboardEvent` fits). */
export interface Press {
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
  key: string
  code: string
}

/** Names a key may be written with; the first of a key is the one written to the file. */
const NAMES: Record<string, readonly string[]> = {
  up: ['arrowup', 'up'], down: ['arrowdown', 'down'], left: ['arrowleft', 'left'], right: ['arrowright', 'right'], enter: ['enter', 'return'], escape: ['escape', 'esc'],
  tab: ['tab'], space: ['space'], backspace: ['backspace'], delete: ['delete', 'del'], insert: ['insert'], home: ['home'], end: ['end'], pageup: ['pageup'], pagedown: ['pagedown'],
  ',': ['comma'], '.': ['period', 'dot'], '/': ['slash'], '\\': ['backslash'], '-': ['minus'], '=': ['equal', 'equals'], '+': ['plus'], '`': ['backtick', 'backquote', 'grave'],
  ';': ['semicolon'], "'": ['quote'], '[': ['bracketleft'], ']': ['bracketright']
}
const BY_NAME = new Map(Object.entries(NAMES).flatMap(([key, names]) => names.map((name) => [name, key] as const)))
const FILE_NAMES: Record<string, string> = {
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', pageup: 'PageUp', pagedown: 'PageDown', '[': 'BracketLeft', ']': 'BracketRight'
}
const MODIFIERS: Record<string, 'primary' | 'ctrl' | 'alt' | 'shift' | 'cmd'> = {
  mod: 'primary', cmdorctrl: 'primary', commandorcontrol: 'primary', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', shift: 'shift',
  cmd: 'cmd', command: 'cmd', meta: 'cmd', super: 'cmd', win: 'cmd', platform: 'cmd'
}
/** The key a US keyboard has at a place: what a shortcut means when a modifier or another layout changes the letter. */
const CODES: Record<string, string> = {
  Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']'
}

function keyName(raw: string): string | null {
  const name = raw.toLowerCase()
  const known = BY_NAME.get(name)
  if (known) return known
  if (/^[a-z0-9,./\\\-=+`;'[\]~]$/.test(name)) return name
  const f = /^f(\d{1,2})$/.exec(name)
  return f && Number(f[1]) >= 1 && Number(f[1]) <= 24 ? `f${Number(f[1])}` : null
}

/** Without Shift alone: that is typing. */
const typesText = (chord: Chord): boolean => !(chord.primary || chord.ctrl || chord.alt || chord.cmd) && chord.key.length === 1

/** Reads `Mod+Shift+K`, `ctrl+alt+]` and `ctrl-shift-k`. Throws with what is wrong. */
export function parseChord(text: string): Chord {
  const whole = text.trim()
  if (!whole) throw new Error('empty shortcut')
  const separator = whole.includes('+') && whole !== '+' ? '+' : '-'
  // `Ctrl++`: the separator itself is the key.
  const isKey = whole.length > 1 && whole.endsWith(separator + separator)
  const parts = (isKey ? whole.slice(0, -2) : whole).split(separator).filter(Boolean)
  const last = isKey ? separator : parts.pop()
  if (!last) throw new Error(`no key in \`${whole}\``)
  const key = keyName(last)
  if (!key) throw new Error(`unknown key \`${last}\``)
  const chord: Chord = { primary: false, ctrl: false, alt: false, shift: false, cmd: false, key }
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()]
    if (!modifier) throw new Error(`unknown modifier \`${part}\``)
    chord[modifier] = true
  }
  if (typesText(chord)) throw new Error(`\`${whole}\` needs Ctrl, Alt or Cmd`)
  return chord
}

/** `Mod` as the key it is on this system. */
const resolved = (chord: Chord, mac: boolean) => ({ ctrl: chord.ctrl || (chord.primary && !mac), alt: chord.alt, shift: chord.shift, cmd: chord.cmd || (chord.primary && mac) })

const MAC_SHOWN: Record<string, string> = { backspace: '⌫', delete: '⌦', enter: '↩', tab: '⇥' }
const SHOWN: Record<string, string> = { up: '↑', down: '↓', left: '←', right: '→', escape: 'Esc', pageup: 'PageUp', pagedown: 'PageDown' }

/** For people, as their system writes it: `⇧⌘K` on macOS, `Ctrl Shift K` elsewhere. */
export function showChord(chord: Chord, mac: boolean): string {
  const { ctrl, alt, shift, cmd } = resolved(chord, mac)
  const { key } = chord
  const shown = (mac ? MAC_SHOWN[key] : undefined) ?? SHOWN[key] ?? (key.length > 1 ? key[0]!.toUpperCase() + key.slice(1) : key.toUpperCase())
  if (mac) return [ctrl && '⌃', alt && '⌥', shift && '⇧', cmd && '⌘', shown].filter(Boolean).join('')
  return [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', cmd && 'Win', shown].filter(Boolean).join(' ')
}

/** For `keybindings.json`: `Mod+Shift+K`. */
export function chordToFile(chord: Chord): string {
  const { key } = chord
  const name = FILE_NAMES[key] ?? NAMES[key]?.[0] ?? key
  return [chord.primary && 'Mod', chord.ctrl && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', chord.cmd && 'Cmd', name[0]!.toUpperCase() + name.slice(1)].filter(Boolean).join('+')
}

/** One text per combination of real keys: two chords with the same one cannot be told apart on this system. */
export function chordId(chord: Chord, mac: boolean): string {
  const { ctrl, alt, shift, cmd } = resolved(chord, mac)
  // `~` is written as such, and typed as Shift+`.
  return chord.key === '~' ? `${+ctrl}${+alt}1${+cmd}\`` : `${+ctrl}${+alt}${+shift}${+cmd}${chord.key}`
}

function pressedKey({ key, code }: Press): string | null {
  if (CODES[code]) return CODES[code]
  if (/^Digit\d$/.test(code)) return code.slice(5)
  const typed = key === ' ' ? 'space' : keyName(key)
  // Alt types another letter on macOS, and a layout without Latin letters has none to match.
  return typed && (typed.length > 1 || /[a-z]/.test(typed)) ? typed : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : typed
}

/** The `chordId` of a key press; `null` for a modifier alone. */
export function pressId(press: Press): string | null {
  const key = pressedKey(press)
  return key && `${+press.ctrlKey}${+press.altKey}${+press.shiftKey}${+press.metaKey}${key}`
}

/** The chord a press records in Settings, with the main modifier as `Mod` so the file works on every system. */
export function chordOfPress(press: Press, mac: boolean): Chord | null {
  const key = pressedKey(press)
  if (!key) return null
  const { ctrlKey, altKey: alt, shiftKey: shift, metaKey } = press
  const chord: Chord = { primary: mac ? metaKey : ctrlKey, ctrl: mac && ctrlKey, alt, shift, cmd: !mac && metaKey, key }
  return typesText(chord) ? null : chord
}
