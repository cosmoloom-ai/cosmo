import fsp from 'node:fs/promises'
import os from 'node:os'
import { MethodError } from '../control_messages'
import { run } from '../process'
import { resourceText } from '../resources_dir'
import type { AccessPage } from '../../shared/computer'
import type { Desktop, Permissions, Window } from './desktop'
import { type Asked, type Bar, type Found, Helper, scrolledTo } from './helper'
import { codeOf, type KeySpec, type Modifier, typed, unknownKey } from './keys'
import type { RawNode } from './tree'

/** macOS, through its Accessibility interface: a script for `osascript`, which every Mac has. */

/** What macOS calls the page where the user allows this: since 27.3 another name, and there also for single apps. */
export function accessPage(release = os.release()): AccessPage {
  const [major = 0, minor = 0] = release.split('.').map(Number)
  return major > 27 || (major === 27 && minor >= 3) ? 'override' : 'accessibility'
}
const PAGE = { accessibility: 'Accessibility', override: 'System & App Protection Override' }[accessPage()]
const WHERE = `in System Settings, Privacy & Security, ${PAGE}`
const NOT_ALLOWED = `macOS does not let Cosmo use other apps yet: the user can allow it ${WHERE}`
const SOME_APPS = 'macOS lets Cosmo use only the apps the user chose: others are not listed, and it takes no keys and no click on a point; reading windows and acting on their elements works'

/** The words the other systems have for these; what is not here is its own name: `AXToolbar` is a toolbar. */
const ROLES: Record<string, string> = {
  AXCheckBox: 'check box', AXRadioButton: 'radio button', AXPopUpButton: 'combo box', AXComboBox: 'combo box', AXMenuButton: 'button', AXStaticText: 'text',
  AXTextField: 'edit', AXTextArea: 'edit', AXSplitGroup: 'pane', AXScrollArea: 'pane', AXLayoutArea: 'group', AXOutline: 'tree', AXTabGroup: 'tab',
  AXWebArea: 'document', AXProgressIndicator: 'progress bar', AXIncrementor: 'spinner'
}
const SUBROLES: Record<string, string> = { AXTabButton: 'tab item', AXSwitch: 'check box', AXToggle: 'check box' }
const NUMBERS = new Set(['AXSlider', 'AXIncrementor', 'AXLevelIndicator', 'AXScrollBar', 'AXSplitter'])
const ON_OFF: Record<string, string> = { 0: 'off', 1: 'on', 2: 'mixed' }

const roleOf = ({ role, subrole }: Found): string =>
  SUBROLES[subrole] ?? ROLES[role] ?? (role.replace(/^AX/, '').replace(/(?<=[a-z])(?=[A-Z])/g, ' ').toLowerCase() || 'unknown')

export function macNode(found: Found): RawNode {
  const { depth, children, name, value, disabled, rect } = found
  const can = (what: string): boolean => found.can.includes(what)
  const role = roleOf(found)
  const pressed = role === 'check box' ? 'Toggle' : role === 'radio button' ? 'Select' : 'Invoke'
  return {
    depth, children, role, name, disabled, rect,
    value: role === 'check box' || role === 'radio button' ? (ON_OFF[value] ?? value) : value,
    actions: [
      ...(can('AXPress') ? [pressed] : []),
      ...(can('set AXSelected') && pressed !== 'Select' ? ['Select'] : []),
      ...(found.expanded === null ? [] : ['Expand', 'Collapse']),
      ...(can('AXScrollToVisible') ? ['ScrollToVisible'] : [])
    ],
    takes: [...(can('set AXValue') ? [NUMBERS.has(found.role) ? 'number' as const : 'text' as const] : []), ...(can('scroll') ? ['scroll' as const] : [])]
  }
}

const FLAGS: Record<Modifier, number> = { shift: 0x20000, ctrl: 0x40000, alt: 0x80000, meta: 0x100000 }
const CODES: Record<string, number> = {
  return: 36, tab: 48, space: 49, backspace: 51, escape: 53, insert: 114, home: 115, pageup: 116, delete: 117, end: 119, pagedown: 121, left: 123, right: 124, down: 125, up: 126
}
const FUNCTION_KEYS = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90]
/** One event takes no more characters. */
const AT_ONCE = 20

/** A key by its number, by the character it has on the user's keyboard, or only text. */
export type MacStroke = { flags: number } & ({ code: number } | { character: string } | { text: string })

export function macPress({ modifiers, key }: KeySpec): MacStroke {
  const flags = modifiers.reduce((all, one) => all | FLAGS[one], 0)
  const code = codeOf(key, CODES, FUNCTION_KEYS)
  if (code !== null) return { code, flags }
  if ([...key].length !== 1) throw unknownKey(key)
  return { character: key, flags }
}

export const macType = (text: string): MacStroke[] =>
  typed(text).flatMap((part): MacStroke[] => ('key' in part ? [{ code: CODES[part.key]!, flags: 0 }] : pieces(part.text).map((piece) => ({ text: piece, flags: 0 }))))

/** Cut between characters, never inside one that takes two units. */
function pieces(text: string): string[] {
  const all: string[] = ['']
  for (const character of text) {
    if (all.at(-1)!.length + character.length > AT_ONCE) all.push('')
    all[all.length - 1] += character
  }
  return all
}

const script = new Helper('/usr/bin/osascript', () => ['-l', 'JavaScript', '-e', resourceText('computer/mac.js')])

export function macDesktop(helper: Asked = script): Desktop {
  /** The elements of the last read. */
  let elements: Found[] = []

  const ask = async <T>(method: string, ...args: unknown[]): Promise<T> => {
    try {
      return await helper.ask<T>(method, ...args)
    } catch (e) {
      if (e instanceof MethodError && e.message === 'not allowed') throw new MethodError('permission_denied', NOT_ALLOWED)
      if (e instanceof MethodError && e.message === 'no input') throw new MethodError('permission_denied', `${SOME_APPS}. The user can allow the whole Mac ${WHERE}`)
      throw e
    }
  }
  const perform = (at: number, action: string): Promise<void> => ask('perform', at, action)
  const set = (at: number, attribute: string, value: unknown): Promise<void> => ask('set', at, attribute, value)

  return {
    system: 'macos',
    async permissions(): Promise<Permissions> {
      const { accessibility, input, screen } = await ask<{ accessibility: boolean; input: boolean; screen: boolean }>('permissions')
      const some = accessibility && !input
      const missing = [...(accessibility ? [] : ['accessibility']), ...(some ? ['input'] : []), ...(screen ? [] : ['screenRecording'])]
      const pages = [...(accessibility && input ? [] : [PAGE]), ...(screen ? [] : ['Screen Recording'])]
      const message = `${some ? `${SOME_APPS}. T` : 't'}he user can allow it in System Settings, Privacy & Security: ${pages.join(' and ')}`
      return { accessibility: accessibility ? 'granted' : 'missing', screenRecording: screen ? 'granted' : 'missing', missing, ...(missing.length && { message }) }
    },
    windows: () => ask<Window[]>('windows'),
    async read(window, max) {
      elements = await ask<Found[]>('read', window, max)
      return elements.map(macNode)
    },
    async act(at, what, text = '') {
      const { can, expanded, role } = elements[at]!
      /** The arrow of a row in a list has a name of its own; what opens on a web page is only pressed. */
      const open = async (on: boolean): Promise<void> => {
        const name = ['AXDisclosing', 'AXExpanded'].find((one) => can.includes(`set ${one}`))
        if (name) await set(at, name, on)
        else if (expanded !== on) await perform(at, 'AXPress')
      }
      switch (what) {
        case 'invoke':
        case 'toggle': await perform(at, 'AXPress'); break
        case 'select': await (can.includes('set AXSelected') && role !== 'AXRadioButton' ? set(at, 'AXSelected', true) : perform(at, 'AXPress')); break
        case 'expand': await open(true); break
        case 'collapse': await open(false); break
        case 'open': await open(!expanded); break
        case 'show': await perform(at, 'AXScrollToVisible'); break
        case 'write': await set(at, 'AXValue', text); break
        case 'append': await ask('append', at, text); break
        case 'number': await ask('setNumber', at, Number(text)); break
        case 'default': return false
      }
      return true
    },
    async scroll(at, across, down, pages) {
      const bar = await ask<Bar | null>('bar', at, across !== 0)
      const next = bar && scrolledTo(bar, across || down, pages)
      if (next !== null) await ask('scrollTo', at, across !== 0, next)
    },
    foreground: () => ask<number>('foreground'),
    raise: (window) => ask('raise', window),
    press: (key) => ask<boolean>('keys', [macPress(key)]),
    type: (text) => ask<boolean>('keys', macType(text)),
    click: (window, x, y) => ask('click', window, x, y),
    async capture({ id }, file) {
      // `-o`: without its shadow, so that a point of the picture is one of the window.
      await run('/usr/sbin/screencapture', ['-x', '-o', `-l${id}`, file], { cwd: '/', limit: 10_000 }).catch((e: Error) => {
        throw new Error(`macOS gave no picture; it may need Screen Recording allowed for Cosmo in System Settings, Privacy & Security (${e.message})`, { cause: e })
      })
      return pictureSize(file)
    },
    stop: () => helper.stop()
  }
}

/** Width and height stand at the beginning of a PNG. */
export async function pictureSize(file: string): Promise<[width: number, height: number]> {
  const picture = await fsp.open(file)
  try {
    const { buffer } = await picture.read(Buffer.alloc(24), 0, 24, 0)
    return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)]
  } finally {
    await picture.close()
  }
}
