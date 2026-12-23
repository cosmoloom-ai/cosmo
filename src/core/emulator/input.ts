import { MethodError } from '../control_messages'
import { fields, list, num, str } from '../util/fields'

/** What an agent asks of a touch screen, as command lines for the shell of an Android device. */

const invalid = (message: string): MethodError => new MethodError('invalid_argument', message)

/** A position (0 to 1) on an axis of `size` pixels. */
export function toPixel(position: number, size: number): number {
  if (!(position >= 0 && position <= 1)) throw invalid(`${position} is outside 0–1 (coordinates are fractions of the screen)`)
  return Math.min(Math.round(position * size), Math.max(size - 1, 0))
}

const KEYS: Record<string, number> = {
  home: 3, back: 4, call: 5, volume_up: 24, volumeup: 24, volume_down: 25, volumedown: 25, power: 26, camera: 27, tab: 61, enter: 66, return: 66,
  up: 19, down: 20, left: 21, right: 22, delete: 67, backspace: 67, del: 67, menu: 82, escape: 111, esc: 111, app_switch: 187, recents: 187
}

/** The Android code of a hardware key. */
export function keycode(name: string): number {
  const code = Object.hasOwn(KEYS, name.toLowerCase()) ? KEYS[name.toLowerCase()] : undefined
  if (code) return code
  throw invalid(`unknown key \`${name}\`: home, back, enter, delete, tab, menu, power, volume_up, volume_down, app_switch, escape`)
}

const ROTATIONS: Record<string, number> = { portrait: 0, landscape_left: 1, landscape: 1, portrait_upside_down: 2, landscape_right: 3 }

/** Android's `user_rotation`. */
export function rotation(name: string): number {
  const found = Object.hasOwn(ROTATIONS, name) ? ROTATIONS[name] : undefined
  if (found === undefined) throw invalid(`\`${name}\`: portrait, landscape_left, landscape_right or portrait_upside_down`)
  return found
}

/**
 * Typing `text`: `input text` takes a word for the shell in which `%s` is a space, and no line breaks; those are the Enter
 * and Tab keys.
 */
export function typing(text: string): string {
  const strange = /[^\x20-\x7e\t\r\n]/u.exec(text)
  if (strange) throw invalid(`adb types ASCII text only, not \`${strange[0]}\``)
  // A `%s` in the text itself is typed in two parts, or it would become a space.
  const parts = text.replaceAll('\r\n', '\n').split(/([\t\r\n]|(?<=%)(?=s))/)
  const command = (part: string): string => {
    if (/[\t\r\n]/.test(part)) return `input keyevent ${part === '\t' ? KEYS.tab : KEYS.enter}`
    return `input text ${quoted(part)}`
  }
  return parts.filter(Boolean).map(command).join(' && ')
}

const quoted = (word: string): string => `'${word.replaceAll(' ', '%s').replaceAll("'", String.raw`'\''`)}'`

export type Size = [width: number, height: number]
export type Point = [x: number, y: number]

const pixels = ([x, y]: Point, [width, height]: Size): string => `${toPixel(x, width)} ${toPixel(y, height)}`

export const swipe = (from: Point, to: Point, ms: number, size: Size): string => `input swipe ${pixels(from, size)} ${pixels(to, size)} ${ms}`

/** The points of a gesture, given as JSON: it starts with `begin` and ends with `end`. */
export function gesturePoints(json: string): Point[] {
  let points: { type: string; x: number; y: number }[]
  try {
    points = list(JSON.parse(json), (raw) => {
      const { type, x, y } = fields(raw)
      return { type: str(type), x: num(x), y: num(y) }
    })
  } catch (e) {
    throw invalid((e as Error).message)
  }
  if (points.length < 2 || points[0]!.type !== 'begin' || points.at(-1)!.type !== 'end') throw invalid('a gesture starts with `begin`, ends with `end`')
  return points.map(({ x, y }) => [x, y])
}

/** A gesture as straight swipes from point to point that share `ms`: `input` knows no longer path. */
export function gesture(points: Point[], ms: number, size: Size): string {
  const each = Math.max(Math.trunc(ms / (points.length - 1)), 10)
  return points.slice(1).map((to, i) => swipe(points[i]!, to, each, size)).join(' && ')
}
