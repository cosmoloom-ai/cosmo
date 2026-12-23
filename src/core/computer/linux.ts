import { MethodError } from '../control_messages'
import { resourceText } from '../resources_dir'
import type { Act, Desktop, Permissions, Window } from './desktop'
import { type Asked, type Bar, type Found, Helper, scrolledTo } from './helper'
import { codeOf, type KeySpec, type Modifier, numbersFrom, typed, unknownKey } from './keys'
import type { RawNode } from './tree'

/** Linux, through AT-SPI: a script for `python3` with the desktop's own bindings, which GNOME and most others have installed. */

/** The words the other systems have for these. */
const ROLES: Record<string, string> = {
  frame: 'window', 'push button': 'button', 'toggle button': 'button', label: 'text', static: 'text', entry: 'edit', 'password text': 'edit', text: 'edit', panel: 'group',
  filler: 'group', section: 'group', 'scroll pane': 'pane', 'split pane': 'pane', 'page tab': 'tab item', 'page tab list': 'tab', 'document web': 'document', 'document frame': 'document',
  'table row': 'row', 'table cell': 'cell', 'tree table': 'tree', icon: 'image', 'spin button': 'spinner', 'check menu item': 'menu item', 'radio menu item': 'menu item'
}
/** What apps call the one thing an element does. */
const PRESSES = ['click', 'press', 'activate', 'jump', 'open']
const EXPANDS = 'expand or contract'
const SWITCHES = new Set(['check box', 'toggle button', 'switch', 'check menu item'])

const pressOf = ({ can }: Found): string | undefined => PRESSES.find((name) => can.includes(name))
const toggleOf = (found: Found): string | undefined => (found.can.includes('toggle') ? 'toggle' : SWITCHES.has(found.role) ? pressOf(found) : undefined)

export function linuxNode(found: Found): RawNode {
  const { depth, children, name, value, disabled, rect, can, expanded } = found
  const isSwitch = toggleOf(found) !== undefined
  return {
    depth, children, name, value, disabled, rect,
    role: ROLES[found.role] ?? (found.role || 'unknown'),
    actions: [
      ...(isSwitch ? ['Toggle'] : pressOf(found) ? ['Invoke'] : []),
      ...(can.includes('select in list') ? ['Select'] : []),
      ...(expanded !== null && can.includes(EXPANDS) ? ['Expand', 'Collapse'] : []),
      'ScrollToVisible'
    ],
    takes: [
      ...(can.includes('set text') ? ['text' as const] : []),
      ...(can.includes('set number') && !can.includes('set text') ? ['number' as const] : []),
      ...(can.includes('scroll') ? ['scroll' as const] : [])
    ]
  }
}

/** The places of the modifiers on every keyboard under X. */
const HELD: Record<Modifier, number> = { ctrl: 37, shift: 50, alt: 64, meta: 133 }
/** X's numbers for keys; a character has its own. */
const SYMBOLS: Record<string, number> = {
  return: 0xff0d, tab: 0xff09, escape: 0xff1b, backspace: 0xff08, delete: 0xffff, insert: 0xff63, space: 0x20, left: 0xff51, up: 0xff52, right: 0xff53, down: 0xff54,
  home: 0xff50, end: 0xff57, pageup: 0xff55, pagedown: 0xff56
}
const FUNCTION_KEYS = numbersFrom(0xffbe, 24)
/** Characters beyond Latin-1 have their Unicode number behind this. */
const UNICODE = 0x1000000

export type LinuxStroke = { held: number[] } & ({ symbol: number } | { text: string })

export function linuxPress({ modifiers, key }: KeySpec): LinuxStroke {
  const held = modifiers.map((one) => HELD[one])
  const known = codeOf(key, SYMBOLS, FUNCTION_KEYS)
  if (known !== null) return { symbol: known, held }
  if ([...key].length !== 1) throw unknownKey(key)
  const character = key.codePointAt(0)!
  return { symbol: character < 0x100 ? character : UNICODE + character, held }
}

export const linuxType = (text: string): LinuxStroke[] => typed(text).map((part) => ('key' in part ? { symbol: SYMBOLS[part.key]!, held: [] } : { text: part.text, held: [] }))

/** `-I`: it looks for modules neither in the folder it starts in, where others can write, nor where variables say. */
const script = new Helper('python3', () => ['-I', '-c', resourceText('computer/linux.py')])

export function linuxDesktop(helper: Asked = script): Desktop {
  /** The elements of the last read. */
  let elements: Found[] = []

  const ask = async <T>(method: string, ...args: unknown[]): Promise<T> => {
    try {
      return await helper.ask<T>(method, ...args)
    } catch (e) {
      if (!/ENOENT|No module named 'gi'|Namespace Atspi not available/.test((e as Error).message)) throw e
      throw new MethodError('permission_denied', 'computer use needs python3 with the AT-SPI bindings (on Debian and Ubuntu: python3-gi and gir1.2-atspi-2.0)')
    }
  }
  /** False: it has no such action. */
  const perform = async (at: number, action: string | undefined): Promise<boolean> => {
    if (action === undefined) return false
    await ask('perform', at, action)
    return true
  }
  const done = async (asked: Promise<unknown>): Promise<true> => {
    await asked
    return true
  }

  function act(at: number, what: Act, text: string): Promise<boolean> {
    const found = elements[at]!
    switch (what) {
      case 'invoke': return perform(at, pressOf(found))
      case 'toggle': return perform(at, toggleOf(found))
      case 'select': return done(ask('select', at))
      case 'expand': return found.expanded ? Promise.resolve(true) : perform(at, EXPANDS)
      case 'collapse': return found.expanded ? perform(at, EXPANDS) : Promise.resolve(true)
      case 'open': return perform(at, EXPANDS)
      case 'show': return done(ask('show', at))
      case 'write': return done(ask('write', at, text))
      case 'append': return done(ask('append', at, text))
      case 'number': return done(ask('number', at, Number(text)))
      case 'default': return Promise.resolve(false)
    }
  }

  return {
    system: 'linux',
    async permissions(): Promise<Permissions> {
      try {
        const { input } = await ask<{ input: boolean }>('permissions')
        const message = 'on Wayland no program may press keys, click a point or take pictures of other apps; reading windows and acting on their elements works'
        return { accessibility: 'granted', screenRecording: input ? 'not_required' : 'missing', missing: input ? [] : ['input', 'screenRecording'], ...(!input && { message }) }
      } catch (e) {
        return { accessibility: 'missing', screenRecording: 'missing', missing: ['accessibility'], message: (e as Error).message }
      }
    },
    windows: () => ask<Window[]>('windows'),
    async read(window, max) {
      elements = await ask<Found[]>('read', window, max)
      return elements.map(linuxNode)
    },
    act: (at, what, text = '') => act(at, what, text),
    async scroll(at, across, down, pages) {
      const bar = await ask<Bar | null>('bar', at, across !== 0)
      const next = bar && scrolledTo(bar, across || down, pages)
      if (next !== null) await ask('scrollTo', at, across !== 0, next)
    },
    foreground: () => ask<number>('foreground'),
    raise: (window) => ask('raise', window),
    press: (key) => ask<boolean>('keys', [linuxPress(key)]),
    type: (text) => ask<boolean>('keys', linuxType(text)),
    click: (window, x, y) => ask('click', window, x, y),
    capture: ({ id }, file) => ask('capture', id, file),
    stop: () => helper.stop()
  }
}
