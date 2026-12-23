/**
 * Text metrics without a font system: the advance widths of Geist and JetBrains Mono, so that boxes are sized and texts wrapped and cut
 * the same way on screen, in the exports and in the tests. Kerning is left out: a text is at most a few percent narrower than measured.
 */

const MONO_ADVANCE = 0.6

/** Advances of Geist in thousandths of an em, from the space (code 32) to the tilde: regular and semibold. */
// prettier-ignore
const REGULAR = [
  250, 213, 346, 478, 629, 802, 620, 178, 274, 274, 430, 558, 201, 419, 201, 480, 663, 384, 619, 613, 615, 626, 593, 524,
  604, 593, 297, 297, 544, 540, 544, 559, 906, 668, 680, 703, 694, 603, 590, 700, 713, 270, 597, 640, 580, 877, 743, 739,
  650, 733, 672, 640, 552, 689, 667, 945, 606, 576, 544, 347, 455, 347, 426, 557, 248, 551, 595, 546, 595, 561, 395, 594,
  581, 244, 260, 590, 267, 877, 581, 573, 595, 595, 379, 520, 392, 575, 536, 819, 585, 537, 537, 389, 264, 389, 523,
]
// prettier-ignore
const SEMIBOLD = [
  236, 243, 376, 552, 656, 818, 677, 195, 306, 306, 424, 566, 225, 418, 225, 508, 683, 427, 642, 637, 643, 656, 615, 538,
  644, 618, 306, 306, 548, 548, 548, 581, 944, 709, 695, 724, 708, 615, 600, 726, 719, 290, 617, 672, 586, 902, 748, 763,
  664, 757, 689, 668, 584, 699, 709, 991, 660, 613, 577, 375, 485, 375, 450, 560, 268, 580, 621, 580, 621, 591, 429, 620,
  601, 269, 308, 628, 297, 892, 601, 603, 621, 621, 409, 553, 427, 597, 584, 839, 628, 570, 567, 401, 284, 401, 523,
]

/** Other characters that labels often have. */
// prettier-ignore
const OTHER: Record<string, number> = {
  ı: 0.244, ł: 0.267, đ: 0.6, Đ: 0.694, ø: 0.573, Ø: 0.739, æ: 0.919, Æ: 0.972, œ: 0.958, Œ: 1.088, ß: 0.588, '\u00a0': 0.25,
  '·': 0.201, '•': 0.312, '…': 0.571, '–': 0.591, '—': 0.907, '’': 0.203, '‘': 0.203, '‚': 0.201, '“': 0.368, '”': 0.368, '„': 0.366, '«': 0.533, '»': 0.537,
  '€': 0.727, '§': 0.549, '©': 0.828, '™': 0.894, '°': 0.404, '²': 0.348, '³': 0.332, '½': 0.8, '×': 0.502, '÷': 0.54, '±': 0.538, '−': 0.52, '↑': 0.712, '↓': 0.712,
  '¡': 0.213, '¿': 0.559,
}
const UNKNOWN = 0.62
/** Semibold is this much wider where no table says. */
const BOLD = 1.06

/** Scripts and symbols drawn on a full square: CJK, Hangul, full-width forms, emoji. */
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u

const isWide = (char: string): boolean => char.charCodeAt(0) >= 0x1100 && WIDE.test(char)

function advance(char: string, bold: boolean): number {
  const table = bold ? SEMIBOLD : REGULAR
  const known = table[char.charCodeAt(0) - 32]
  if (known !== undefined) return known / 1000
  if (isWide(char)) return 1
  const other = OTHER[char]
  if (other !== undefined) return bold ? other * BOLD : other
  // an accent does not change how wide a letter is
  const letter = table[char.normalize('NFD').charCodeAt(0) - 32]
  return letter !== undefined ? letter / 1000 : bold ? UNKNOWN * BOLD : UNKNOWN
}

export interface Font {
  size: number
  mono?: boolean
  bold?: boolean
}

function charWidth(char: string, font: Font): number {
  if (font.mono) return font.size * (isWide(char) ? 1 : MONO_ADVANCE)
  return font.size * advance(char, font.bold === true)
}

/** Width of `text` in px. */
export function width(text: string, font: Font): number {
  let w = 0
  for (const char of text) w += charWidth(char, font)
  return w
}

/** `text` cut with an ellipsis to fit `max` px. */
export function truncate(text: string, font: Font, max: number): string {
  const room = max - charWidth('…', font)
  let w = 0
  let end = 0 // where to cut when the whole text does not fit
  let at = 0
  for (const char of text) {
    w += charWidth(char, font)
    if (w > max) return `${text.slice(0, end).trimEnd()}…`
    at += char.length
    if (w <= room) end = at
  }
  return text
}

/** Lines of `text` wrapped at spaces to `max` px (long words are broken); at most `maxLines`, the last one cut with an ellipsis. */
export function wrap(text: string, font: Font, max: number, maxLines: number): string[] {
  const out: string[] = []
  const space = charWidth(' ', font)
  for (const paragraph of text.split('\n')) {
    let line = ''
    let used = 0
    for (const word of paragraph.split(' ')) {
      const w = width(word, font)
      if (line && used + space + w <= max) {
        line += ` ${word}`
        used += space + w
        continue
      }
      if (line) out.push(line)
      line = word
      used = w
      if (w <= max) continue
      line = ''
      used = 0
      for (const char of word) {
        const cw = charWidth(char, font)
        if (line && used + cw > max) {
          out.push(line)
          line = ''
          used = 0
        }
        line += char
        used += cw
      }
    }
    out.push(line)
    if (out.length > maxLines) return [...out.slice(0, maxLines - 1), truncate(`${out[maxLines - 1]} …`, font, max)]
  }
  return out
}
