import { describe, expect, it } from 'vitest'
import { chordId, chordOfPress, chordToFile, parseChord, pressId, showChord } from '../../src/shared/chord'
import { defaultChords, SHORTCUTS } from '../../src/shared/shortcuts'

const press = (key: string, code: string, mods = ''): Parameters<typeof pressId>[0] => ({ key, code, ctrlKey: mods.includes('c'), altKey: mods.includes('a'), shiftKey: mods.includes('s'), metaKey: mods.includes('m') })

describe('chords', () => {
  it('reads every written form', () => {
    for (const text of ['Mod+Shift+K', 'cmdorctrl+shift+k', 'mod-shift-k']) expect(chordToFile(parseChord(text))).toBe('Mod+Shift+K')
    expect(parseChord('Ctrl++').key).toBe('+')
    expect(parseChord('ctrl--').key).toBe('-')
    expect(chordToFile(parseChord('ctrl+alt+]'))).toBe('Ctrl+Alt+BracketRight')
  })
  it('says what is wrong', () => {
    expect(() => parseChord('')).toThrow('empty shortcut')
    expect(() => parseChord('Hyper+K')).toThrow('unknown modifier `Hyper`')
    expect(() => parseChord('Mod+Foo')).toThrow('unknown key `Foo`')
    expect(() => parseChord('Shift+K')).toThrow('needs Ctrl, Alt or Cmd')
  })
  it('shows the keys of the system', () => {
    expect(showChord(parseChord('Mod+Shift+ArrowDown'), true)).toBe('⇧⌘↓')
    expect(showChord(parseChord('Mod+Shift+ArrowDown'), false)).toBe('Ctrl Shift ↓')
    expect(showChord(parseChord('Mod+Comma'), false)).toBe('Ctrl ,')
    expect(showChord(parseChord('Alt+Enter'), true)).toBe('⌥↩')
    expect(showChord(parseChord('Alt+Enter'), false)).toBe('Alt Enter')
  })
  it('matches presses on any layout', () => {
    const id = (text: string, mac = false): string => chordId(parseChord(text), mac)
    expect(pressId(press('k', 'KeyK', 'c'))).toBe(id('Mod+K'))
    expect(pressId(press('k', 'KeyK', 'm'))).toBe(id('Mod+K', true))
    // Shift changes the character, Option types another one, a Russian layout has no Latin letters.
    expect(pressId(press('}', 'BracketRight', 'ms'))).toBe(id('Mod+Shift+]', true))
    expect(pressId(press('å', 'KeyA', 'ma'))).toBe(id('Mod+Alt+A', true))
    expect(pressId(press('л', 'KeyK', 'c'))).toBe(id('Mod+K'))
    expect(pressId(press('~', 'Backquote', 'cs'))).toBe(id('Ctrl+~'))
    expect(pressId(press('Shift', 'ShiftLeft', 's'))).toBeNull()
  })
  it('records a press as a portable chord', () => {
    expect(chordToFile(chordOfPress(press('K', 'KeyK', 'ms'), true)!)).toBe('Mod+Shift+K')
    expect(chordToFile(chordOfPress(press('K', 'KeyK', 'cs'), false)!)).toBe('Mod+Shift+K')
    expect(chordOfPress(press('k', 'KeyK'), true)).toBeNull()
  })
  it('has a table with unique ids and valid defaults that survive the file', () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length)
    for (const shortcut of SHORTCUTS) for (const mac of [true, false]) for (const chord of defaultChords(shortcut, mac)) expect(parseChord(chordToFile(chord))).toEqual(chord)
  })
})

it('gives a key of terminals and tabs to one command each: the tabs, which hear first, would keep the panes from theirs', () => {
  const keys = (id: string): string[] => defaultChords(SHORTCUTS.find((shortcut) => shortcut.id === id)!, false).map((chord) => chordId(chord, false))
  for (const [pane, tab] of [['pane.next', 'tab.nextSameType'], ['pane.previous', 'tab.previousSameType']] as const) expect(keys(tab).filter((key) => keys(pane).includes(key)), tab).toEqual([])
})

// T11
it('leaves plain Ctrl and a letter to the program in a terminal on Windows and Linux: what works there has other keys too', () => {
  const isPrograms = (chord: ReturnType<typeof parseChord>): boolean => /^[a-z]$/.test(chord.key) && (chord.ctrl || chord.primary) && !chord.shift && !chord.alt && !chord.cmd
  const usable = (id: string): boolean => defaultChords(SHORTCUTS.find((shortcut) => shortcut.id === id)!, false).some((chord) => !isPrograms(chord))
  const inTerminals = SHORTCUTS.filter((shortcut) => 'context' in shortcut && (shortcut.context === 'terminal' || shortcut.context === 'tabs')).map(({ id }) => id)
  // A terminal is opened from there with `terminal.new`.
  expect(inTerminals.filter((id) => !usable(id))).toEqual(['tab.newTerminal'])
  for (const id of ['terminal.new', 'app.palette', 'tab.close', 'pane.splitRight', 'pane.splitDown']) expect(usable(id), id).toBe(true)
})
