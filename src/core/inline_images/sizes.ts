import { MAX_DIMENSION, MAX_PIXELS } from './limits'

export type Size = readonly [width: number, height: number]

/** The size of a PNG, JPEG or GIF, from its first bytes. */
export function imageSize(data: Uint8Array): Size | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (data.length >= 24 && view.getUint32(0) === 0x89504e47) return [view.getUint32(16), view.getUint32(20)]
  if (data.length >= 10 && view.getUint32(0) === 0x47494638) return [view.getUint16(6, true), view.getUint16(8, true)]
  if (data[0] !== 0xff || data[1] !== 0xd8) return null
  // A JPEG: marker after marker, up to the one that starts the picture (all C0 to CF but three).
  for (let at = 2; at + 9 < data.length && data[at] === 0xff; at += 2 + view.getUint16(at + 2)) {
    const marker = data[at + 1]!
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [view.getUint16(at + 7), view.getUint16(at + 5)]
  }
  return null
}

/** Painting the same rows again (a pass per colour) needs no memory, so this limits how long an image can keep a window busy. */
const MAX_SIXEL_WORK = 4 * MAX_PIXELS

const [QUOTE, HASH, DOLLAR, MINUS, REPEAT, SEMICOLON] = [0x22, 0x23, 0x24, 0x2d, 0x21, 0x3b]
/** A character from here to `~` draws six pixels, one below the other: a bit each. */
const SIXEL = 0x3f

/** The size of a Sixel image (`P…q` and its data); null when it shows nothing, or would take too much to draw. */
export function sixelSize(body: Uint8Array): Size | null {
  let [width, height, x, top, work] = [0, 0, 0, 0, 0]
  let raster: Size = [0, 0]
  let at = body.indexOf(0x71) + 1
  const number = (): number => {
    let value = 0
    for (; body[at]! >= 0x30 && body[at]! <= 0x39; at++) value = Math.min(value * 10 + body[at]! - 0x30, 1e9)
    return value
  }
  const numbers = (): number[] => {
    const all = [number()]
    while (body[at] === SEMICOLON) all.push((at++, number()))
    return all
  }
  while (at < body.length) {
    const byte = body[at++]!
    if (byte >= SIXEL && byte <= 0x7e) {
      x++
      if (byte === SIXEL) continue
      work++
    } else if (byte === REPEAT) {
      const columns = Math.max(number(), 1)
      const bits = Math.max(body[at++]! - SIXEL, 0)
      x += columns
      if (!bits) continue
      work += columns * bitCount(bits)
      if (work > MAX_SIXEL_WORK) return null
    } else {
      if (byte === DOLLAR) x = 0
      else if (byte === MINUS) [x, top] = [0, top + 6]
      else if (byte === HASH) numbers()
      else if (byte === QUOTE) {
        const [, , w = 0, h = 0] = numbers()
        if (!height) raster = [w, h]
      }
      continue
    }
    if (x > width) width = x
    height = top + 6
  }
  const drawn: Size = [Math.max(width, raster[0]), Math.max(height, raster[1])]
  if (!drawn[0] || !drawn[1] || Math.max(...drawn) > MAX_DIMENSION || drawn[0] * drawn[1] > MAX_PIXELS) return null
  return raster[0] && raster[1] ? raster : drawn
}

function bitCount(bits: number): number {
  let count = 0
  for (; bits; bits &= bits - 1) count++
  return count
}

/**
 * The size an iTerm2 image is shown at, in pixels, as xterm's image addon draws it: null when it is not shown. `body` is
 * the sequence's text (`]1337;File=…:base64`), `screen` the terminal and `cell` one character in pixels.
 */
export function iterm2Size(body: Uint8Array, screen: Size, cell: Size): Size | null {
  const colon = body.indexOf(0x3a)
  if (colon < 0) return null
  const text = latin1(body.subarray(0, colon))
  const args = new Map(text.slice(text.indexOf('=') + 1).split(';').map((pair) => pair.split('=', 2) as [string, string]))
  // The size is in the first bytes, but a JPEG may carry a preview before it.
  const natural = imageSize(decodeBase64(body.subarray(colon + 1, colon + 1 + (256 << 10))) ?? new Uint8Array())
  if (args.get('inline') !== '1' || !args.get('size') || !natural) return null
  const [width, height] = natural
  const w = side(args.get('width'), screen[0], cell[0])
  const h = side(args.get('height'), screen[1], cell[1])
  const shown: Size = w
    ? [w, args.get('preserveAspectRatio') === '0' && h ? h : (height * w) / width]
    : h
      ? [(width * h) / height, h]
      : scaled(natural, Math.min(screen[0] / width, (screen[1] - cell[1]) / height, 1))
  return [Math.floor(shown[0]), Math.floor(shown[1])]
}

const scaled = ([width, height]: Size, by: number): Size => [width * by, height * by]

/** A width or height: cells, pixels (`40px`), a part of the screen (`50%`), or 0 for the image's own (`auto`). */
function side(value: string | undefined, screen: number, cell: number): number {
  const number = Number.parseFloat(value ?? '')
  if (!(number > 0)) return 0
  return value!.endsWith('%') ? (number * screen) / 100 : value!.endsWith('px') ? number : number * cell
}

const decoder = new TextDecoder('latin1')

export const latin1 = (bytes: Uint8Array): string => decoder.decode(bytes)

/** Part of the language, not yet of TypeScript's library for it. */
type Base64 = { fromBase64(text: string): Uint8Array }
type WithBase64 = { toBase64(): string }

/** null when it is not base64. Padding may be missing. */
export function decodeBase64(text: Uint8Array): Uint8Array | null {
  try {
    return (Uint8Array as unknown as Base64).fromBase64(latin1(text))
  } catch {
    return null
  }
}

export const encodeBase64 = (data: Uint8Array): string => (data as unknown as WithBase64).toBase64()
