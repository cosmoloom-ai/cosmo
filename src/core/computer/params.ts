import { MethodError } from '../control_messages'
import { bool, fields, num, str } from '../util/fields'
import { reason } from '../util/paths'

/** What a command may say; null: not said. */
export interface Params {
  /** `pid:N`, a program, or the title of a window. */
  app: string | null
  window_id: number | null
  window_index: number | null
  element_index: number | null
  /** On the screen, in pixels. */
  x: number | null
  y: number | null
  text: string | null
  value: string | null
  key: string | null
  direction: string | null
  pages: number | null
  action: string | null
  query: string | null
  max_elements: number | null
  no_screenshot: boolean
  /** Bring the window to the front when a command needs the real keyboard or pointer. */
  restore_window: boolean
  allow_system_shortcut: boolean
  full_tree: boolean
  /** Milliseconds. */
  timeout: number | null
  enabled: string | null
  window_title: string | null
}

export function readParams(raw: unknown): Params {
  try {
    const p = fields(raw)
    const text = (v: unknown): string | null => (v === undefined || v === null ? null : str(v))
    const number = (v: unknown): number | null => (v === undefined || v === null ? null : Math.trunc(num(v)))
    return {
      app: text(p.app),
      window_id: number(p.window_id),
      window_index: number(p.window_index),
      element_index: number(p.element_index),
      x: number(p.x),
      y: number(p.y),
      text: text(p.text),
      value: text(p.value),
      key: text(p.key),
      direction: text(p.direction),
      pages: number(p.pages),
      action: text(p.action),
      query: text(p.query),
      max_elements: number(p.max_elements),
      no_screenshot: bool(p.no_screenshot, false),
      restore_window: bool(p.restore_window, false),
      allow_system_shortcut: bool(p.allow_system_shortcut, false),
      full_tree: bool(p.full_tree, false),
      timeout: number(p.timeout),
      enabled: text(p.enabled),
      window_title: text(p.window_title)
    }
  } catch (e) {
    throw new MethodError('invalid_argument', reason(e))
  }
}

/** A parameter the command cannot do without, by its flag. */
export function required<T>(value: T | null, flag: string): T {
  if (value === null) throw new MethodError('invalid_argument', `--${flag} is required`)
  return value
}
