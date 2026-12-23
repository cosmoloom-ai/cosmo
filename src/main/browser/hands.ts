import { sleep } from '../../core/util/async'
import type { Tab } from './tab'

/** The mouse and the keyboard of an agent in a page: real presses, so a page cannot tell them from the user's. */

const MAC = process.platform === 'darwin'
const ALT = 1
const CTRL = 2
const META = 4
const SHIFT = 8
const MODIFIERS: Record<string, number> = { alt: ALT, option: ALT, ctrl: CTRL, control: CTRL, meta: META, cmd: META, command: META, shift: SHIFT, mod: MAC ? META : CTRL }
/** Name → `key`, its number on Windows, what it types. */
const KEYS: Record<string, [key: string, code: number, text?: string]> = {
  enter: ['Enter', 13, '\r'], tab: ['Tab', 9], escape: ['Escape', 27], esc: ['Escape', 27], backspace: ['Backspace', 8], delete: ['Delete', 46], space: [' ', 32, ' '],
  arrowup: ['ArrowUp', 38], arrowdown: ['ArrowDown', 40], arrowleft: ['ArrowLeft', 37], arrowright: ['ArrowRight', 39], up: ['ArrowUp', 38], down: ['ArrowDown', 40], left: ['ArrowLeft', 37], right: ['ArrowRight', 39],
  home: ['Home', 36], end: ['End', 35], pageup: ['PageUp', 33], pagedown: ['PageDown', 34]
}
/** What the system does with these on macOS; the page only hears of the keys. */
const EDITS: Record<string, string> = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo' }

export interface Stroke {
  key: string
  code: string
  number: number
  text?: string
  modifiers: number
  edit?: string
}

/** Reads `Enter`, `Shift+Tab`, `Mod+A`, `x`. Null: no such key. */
export function readKey(name: string): Stroke | null {
  const parts = name === '+' ? ['+'] : name.split('+').map((part) => part.trim())
  const last = parts.pop() || '+'
  let modifiers = 0
  for (const part of parts) {
    const modifier = MODIFIERS[part.toLowerCase()]
    if (!modifier) return null
    modifiers |= modifier
  }
  const named = KEYS[last.toLowerCase()]
  if (named) return { key: named[0], code: named[0] === ' ' ? 'Space' : named[0], number: named[1], ...(named[2] && !(modifiers & (CTRL | META | ALT)) && { text: named[2] }), modifiers }
  const f = /^f(\d{1,2})$/i.exec(last)
  if (f && Number(f[1]) <= 12) return { key: `F${f[1]}`, code: `F${f[1]}`, number: 111 + Number(f[1]), modifiers }
  if ([...last].length !== 1) return null
  const types = !(modifiers & (CTRL | META | ALT))
  const letter = modifiers & SHIFT ? last.toUpperCase() : last
  const isMain = Boolean(modifiers & (MAC ? META : CTRL))
  return {
    key: letter, code: /[a-z]/i.test(last) ? `Key${last.toUpperCase()}` : /\d/.test(last) ? `Digit${last}` : '', number: last.toUpperCase().charCodeAt(0), ...(types && { text: letter }), modifiers,
    ...(isMain && MAC && EDITS[last.toLowerCase()] && { edit: EDITS[last.toLowerCase()] })
  }
}

export async function press(tab: Tab, { key, code, number, text, modifiers, edit }: Stroke): Promise<void> {
  const base = { key, code, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number, modifiers }
  tab.press()
  await tab.cdp!.send('Input.dispatchKeyEvent', { ...base, type: text ? 'keyDown' : 'rawKeyDown', ...(text && { text, unmodifiedText: text }), ...(edit && { commands: [edit] }) })
  await tab.cdp!.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
}

/** Presses at a place in the page's own points. */
export async function click(tab: Tab, { x, y }: { x: number; y: number }, { times = 1, button = 'left' }: { times?: number; button?: 'left' | 'right' } = {}): Promise<void> {
  // The engine counts in points of the screen, also where the page is shown smaller.
  const { scale } = tab.fitted
  const at = { x: x * scale, y: y * scale, button, pointerType: 'mouse' }
  tab.press()
  await tab.cdp!.send('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' })
  for (let clickCount = 1; clickCount <= times; clickCount++) {
    await tab.cdp!.send('Input.dispatchMouseEvent', { ...at, type: 'mousePressed', clickCount })
    await tab.cdp!.send('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', clickCount })
  }
}

export async function hover(tab: Tab, { x, y }: { x: number; y: number }): Promise<void> {
  const { scale } = tab.fitted
  await tab.cdp!.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x * scale, y: y * scale, button: 'none' })
}

/** Waits until the page has done what a press started: a moment for scripts, longer while another page loads. */
export async function settled(tab: Tab, most = 8000): Promise<void> {
  const start = performance.now()
  await sleep(80)
  while (tab.loading && performance.now() - start < most) await sleep(50)
}
