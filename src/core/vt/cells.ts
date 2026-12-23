import type { Line } from './xterm'

/** How xterm packs a cell: the character word, and the foreground and background words with their flags. */
export const CELL = 3
export const CODE_MASK = 0x1fffff
export const COMBINED = 0x200000
export const WIDTH_SHIFT = 22

export const COLOR_MODE = 0x3000000
export const COLOR_16 = 0x1000000
export const COLOR_256 = 0x2000000
export const COLOR_BITS = 0x3ffffff

export const FG = { inverse: 0x4000000, bold: 0x8000000, underline: 0x10000000, blink: 0x20000000, invisible: 0x40000000, strike: 0x80000000 }
export const BG = { italic: 0x4000000, dim: 0x8000000, extended: 0x10000000, protected: 0x20000000, overline: 0x40000000 }

/** A pen: the two words, and what does not fit in them. */
export interface Attributes {
  readonly fg: number
  readonly bg: number
  readonly extended: {
    readonly underlineStyle: number
    readonly underlineColor: number
    /** The hyperlink, 0 for none. */
    readonly urlId: number
  }
}

/** The character that stands for a part of an image (Kitty graphics); no text of its own. */
const PLACEHOLDER = 0x10eeee

/** The text of columns `from` to `to` (excluded) of a row: a blank for an empty cell, nothing for the second half of a wide one. */
export function cellText(line: Line, from: number, to: number): string {
  const { _data: data } = line
  let text = ''
  for (let x = from; x < to; x++) {
    const content = data[x * CELL]!
    const code = content & CODE_MASK
    if (content & COMBINED) {
      const combined = line._combined[x]!
      text += combined.codePointAt(0) === PLACEHOLDER ? ' ' : combined
    } else if (code === PLACEHOLDER) text += ' '
    else if (code > 0xffff) text += String.fromCodePoint(code)
    else if (code > 0) text += String.fromCharCode(code)
    // A cell without a width follows a wide character.
    else if (content >>> WIDTH_SHIFT > 0) text += ' '
  }
  return text
}

/** A whole row without the blanks at its end. */
export const lineText = (line: Line | undefined): string => (line ? cellText(line, 0, line.getTrimmedLength()).trimEnd() : '')

/** Whether the cell at `x` shows something without a character: a background, a line. */
export function showsStyle(line: Line, x: number): boolean {
  const [fg, bg] = [line._data[x * CELL + 1]!, line._data[x * CELL + 2]!]
  return (bg & (COLOR_MODE | BG.overline)) !== 0 || (fg & (FG.underline | FG.inverse | FG.strike)) !== 0
}
