import './util/sandbox'
import { describe, expect, it } from 'vitest'
import { Vt } from '../../src/core/vt'
import { encodeKey, type KeyModes, type Mods } from '../../src/core/vt/keyboard'

const none: Mods = { shift: false, ctrl: false, alt: false, super_key: false }
const held = (...names: (keyof Mods)[]): Mods => ({ ...none, ...Object.fromEntries(names.map((name) => [name, true])) })
const legacy: KeyModes = { appCursor: false, otherKeys: false, kitty: 0, win32: false }

/** What a terminal's keyboard sends after a program wrote `asked`. */
function keyboard(...asked: string[]): (key: string, mods?: Mods, text?: string | null) => string {
  const vt = new Vt(20, 5, { images: false, scrollback: 0 })
  for (const text of asked) vt.write(text)
  return (key, mods = none, text = null) => vt.encodeKey(key, text, mods).toString()
}

describe('keys', () => {
  it('without a wish of the program', () => {
    const send = keyboard()
    expect(['enter', 'tab', 'escape', 'backspace', 'space'].map((key) => send(key))).toEqual(['\r', '\t', '\x1b', '\x7f', ' '])
    expect(['up', 'home', 'delete', 'pagedown', 'f1', 'f3', 'f5', 'f12'].map((key) => send(key))).toEqual([
      '\x1b[A', '\x1b[H', '\x1b[3~', '\x1b[6~', '\x1bOP', '\x1bOR', '\x1b[15~', '\x1b[24~'
    ])
    expect([send('up', held('ctrl')), send('f1', held('shift')), send('delete', held('ctrl', 'shift'))]).toEqual(['\x1b[1;5A', '\x1b[1;2P', '\x1b[3;6~'])
    expect([send('a', none, 'a'), send('ä', none, 'ä'), send('a', held('shift')), send('1', held('shift'))]).toEqual(['a', 'ä', 'A', '!'])
    expect([send('nonsense'), send('nonsense', none, '\x07')], 'no key, and control text is not text').toEqual(['', ''])
  })

  it('Tab and Shift+Tab reach the program', () => {
    expect([keyboard()('tab'), keyboard()('tab', held('shift'))]).toEqual(['\t', '\x1b[Z'])
    expect(keyboard('\x1b[>1u')('tab', held('shift'))).toBe('\x1b[9;2u')
  })

  it('Ctrl sends the control character of every key that has one', () => {
    const send = keyboard()
    const ctrl = (key: string, ...more: (keyof Mods)[]): string => send(key, held('ctrl', ...more))
    expect(['[', 'i', 'm', '-', 'c', 'space', '\\', ']', '/'].map((key) => ctrl(key))).toEqual(['\x1b', '\t', '\r', '\x1f', '\x03', '\0', '\x1c', '\x1d', '\x1f'])
    expect([ctrl('_', 'shift'), ctrl('c', 'shift'), ctrl('C')]).toEqual(['\x1f', '\x03', '\x03'])
    expect(ctrl('c', 'alt')).toBe('\x1b\x03')
    expect(keyboard('\x1b[>4;2m')('[', held('ctrl')), 'the chord, for a program that wants chords').toBe('\x1b[27;5;91~')
  })

  it('cursor keys and pastes follow the modes', () => {
    const vt = new Vt(20, 5, { images: false, scrollback: 0 })
    expect(vt.encodePaste('a\nb\r\nc').toString()).toBe('a\rb\rc')
    vt.write('\x1b[?1h\x1b[?2004h')
    expect([vt.appCursor(), vt.encodeKey('up', null, none).toString()]).toEqual([true, '\x1bOA'])
    expect(vt.encodePaste('a\nb\x1b[201~').toString(), 'nothing pasted ends the paste').toBe('\x1b[200~a\nb [201~\x1b[201~')
  })
})

describe('Alt', () => {
  const alt = held('alt')

  it('is the ESC prefix where it types no character', () => {
    // Option as Alt: the window gives no text.
    for (const optionTypes of [true, false]) expect(encodeKey('b', null, alt, legacy, optionTypes)).toBe('\x1bb')
    expect(encodeKey('enter', null, alt, legacy, true)).toBe('\x1b\r')
    expect(encodeKey('backspace', null, alt, legacy, true)).toBe('\x1b\x7f')
    expect(encodeKey('left', null, alt, legacy, true)).toBe('\x1b[1;3D')
  })

  it('that types a character sends the character', () => {
    expect(encodeKey('a', 'ä', alt, legacy, false)).toBe('ä')
    expect(encodeKey('l', '@', alt, legacy, true), 'Option on a Mac').toBe('@')
    expect(encodeKey('b', 'b', alt, legacy, false), 'elsewhere a plain letter is Alt with it').toBe('\x1bb')
  })
})

describe('the kitty keyboard protocol', () => {
  it('sends chords, and text as text', () => {
    const send = keyboard('\x1b[>1u')
    expect([send('i', held('ctrl')), send('a', none, 'a'), send('escape'), send('enter')]).toEqual(['\x1b[105;5u', 'a', '\x1b[27u', '\r'])
    expect([send('enter', held('shift')), send('up'), send('up', held('shift')), send('f5')]).toEqual(['\x1b[13;2u', '\x1b[A', '\x1b[1;2A', '\x1b[15~'])
  })

  it('everything as escape codes, with other characters of the key and the text', () => {
    const send = keyboard('\x1b[>29u')
    expect(send('a', held('shift'), 'A')).toBe('\x1b[97:65;2;65u')
    expect(send('a', none, 'a')).toBe('\x1b[97;;97u')
    expect(send('enter')).toBe('\x1b[13u')
  })

  it('keeps a stack for each screen', () => {
    const chord = held('ctrl')
    expect(keyboard('\x1b[>1u', '\x1b[>5u', '\x1b[<u')('i', chord)).toBe('\x1b[105;5u')
    expect(keyboard('\x1b[>1u', '\x1b[<9u')('i', chord)).toBe('\t')
    expect(keyboard('\x1b[>1u', '\x1b[?1049h')('i', chord), 'the full-screen program starts anew').toBe('\t')
    expect(keyboard('\x1b[>1u', '\x1b[?1049h', '\x1b[?1049l')('i', chord)).toBe('\x1b[105;5u')
    expect(keyboard('\x1b[=1u', '\x1b[=2;3u', '\x1b[=1;3u')('i', chord)).toBe('\t')
    expect(keyboard('\x1b[>1u', '\x1bc')('i', chord)).toBe('\t')
  })
})

describe('Windows key events', () => {
  it('carry Escape and Enter with modifiers, once ConPTY asks', () => {
    expect(keyboard()('enter', held('shift'))).toBe('\x1b[27;2;13~')
    const send = keyboard('\x1b[6n\x1b[?90', '01h\x1b[?1004h')
    expect(send('enter', held('shift'))).toBe('\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_')
    expect(send('enter', held('ctrl'))).toBe('\x1b[13;28;10;1;8;1_\x1b[13;28;10;0;8;1_')
    const escape = '\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_'
    expect([send('escape'), send('[', held('ctrl'))]).toEqual([escape, escape])
    expect([send('enter'), send('a', none, 'a')]).toEqual(['\r', 'a'])
    expect(keyboard('\x1b[?9001h\x1b[?9001l')('escape')).toBe('\x1b')
  })
})
