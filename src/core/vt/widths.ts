import type { IUnicodeHandling } from '@xterm/headless'

/**
 * How many columns a character takes, the same in the core's screens and in the window's: programs count emoji as two columns
 * and a sequence (👩‍💻, ✍️, 🇹🇷) as one character. xterm's own tables are from 2010 and count code points.
 */

/** East Asian wide and full-width ranges that are not emoji. */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2630, 0x2637], [0x268a, 0x268f], [0x2e80, 0x2e99], [0x2e9b, 0x2ef3], [0x2f00, 0x2fd5], [0x2ff0, 0x303e],
  [0x3041, 0x3096], [0x3099, 0x30ff], [0x3105, 0x312f], [0x3131, 0x318e], [0x3190, 0x31e5], [0x31ef, 0x321e], [0x3220, 0x3247], [0x3250, 0xa48c],
  [0xa490, 0xa4c6], [0xa960, 0xa97c], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe52], [0xfe54, 0xfe66], [0xfe68, 0xfe6b],
  [0xff01, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x16fe4], [0x16ff0, 0x16ff6], [0x17000, 0x18cd5], [0x18cff, 0x18d1e], [0x18d80, 0x18df2],
  [0x1aff0, 0x1affe], [0x1b000, 0x1b122], [0x1b132, 0x1b132], [0x1b150, 0x1b152], [0x1b155, 0x1b155], [0x1b164, 0x1b167], [0x1b170, 0x1b2fb],
  [0x1d300, 0x1d356], [0x1d360, 0x1d376], [0x1f200, 0x1f202], [0x1f210, 0x1f23b], [0x1f240, 0x1f248], [0x1f250, 0x1f251], [0x1f260, 0x1f265],
  [0x20000, 0x2fffd], [0x30000, 0x3fffd]
]

const EMOJI = /^\p{Emoji_Presentation}$/u
const PICTURE = /^\p{Extended_Pictographic}$/u
const MARK = /^[\p{Mn}\p{Me}\p{Cf}\u1160-\u11ff\ud7b0-\ud7fb]$/u

const JOINER = 0x200d
const EMOJI_STYLE = 0xfe0f
const KEYCAP = 0x20e3

function measure(code: number): 0 | 1 | 2 {
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0
  if (code < 0x300) return 1
  const char = String.fromCodePoint(code)
  if (MARK.test(char)) return 0
  return EMOJI.test(char) || WIDE.some(([from, to]) => code >= from && code <= to) ? 2 : 1
}

/** Width of each code point plus one, as they are met; 0: not yet looked at. */
const known = new Uint8Array(0x110000)

export function charWidth(code: number): 0 | 1 | 2 {
  let width = known[code]!
  if (width === 0) known[code] = width = measure(code) + 1
  return (width - 1) as 0 | 1 | 2
}

/** What the character so far is, for the next code point: whether that one joins it. */
const enum Kind {
  Plain,
  Picture,
  PictureJoined,
  FlagHalf
}

/** Skin tones. */
const isTone = (code: number): boolean => code >= 0x1f3fb && code <= 0x1f3ff
const isFlagHalf = (code: number): boolean => code >= 0x1f1e6 && code <= 0x1f1ff
const pack = (kind: Kind, width: number, joins: boolean): number => (kind << 3) | (width << 1) | (joins ? 1 : 0)

/** xterm's packed answer for `code` after a character described by `before` (0: none): its kind, the whole width, does it join. */
function properties(code: number, before: number): number {
  if (code < 0x300) return pack(Kind.Plain, charWidth(code), false)
  const kind = before >> 3
  const width = (before >> 1) & 3
  if (width > 0) {
    if (code === EMOJI_STYLE) return pack(kind, kind === Kind.Picture ? 2 : width, true)
    if (code === KEYCAP) return pack(kind, 2, true)
    if (code === JOINER) return pack(kind === Kind.Picture ? Kind.PictureJoined : kind, width, true)
    if (isTone(code) && kind === Kind.Picture) return pack(kind, 2, true)
    if (isFlagHalf(code) && kind === Kind.FlagHalf) return pack(Kind.Plain, width, true)
    if (kind === Kind.PictureJoined && PICTURE.test(String.fromCodePoint(code))) return pack(Kind.Picture, 2, true)
  }
  const own = charWidth(code)
  if (own === 0) return pack(kind, width, width > 0)
  if (isFlagHalf(code)) return pack(Kind.FlagHalf, 2, false)
  // Letters and ideographs are never pictures; asking the pattern is slow.
  const picture = code >= 0x2000 && (code < 0x2e80 || code >= 0x1f000) && PICTURE.test(String.fromCodePoint(code))
  return pack(picture ? Kind.Picture : Kind.Plain, own, false)
}

const VERSION = 'cosmo'

/** Make an xterm terminal (headless or in a window) count columns this way. */
export function useCharWidths(terminal: { readonly unicode: IUnicodeHandling }): void {
  terminal.unicode.register({ version: VERSION, wcwidth: charWidth, charProperties: properties })
  terminal.unicode.activeVersion = VERSION
}
