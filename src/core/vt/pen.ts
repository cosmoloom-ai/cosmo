import { type Attributes, BG, COLOR_256, COLOR_BITS, COLOR_MODE, FG } from './cells'

const FG_STYLE = ~COLOR_BITS
/** Protected cells have no look. */
const BG_STYLE = BG.italic | BG.dim | BG.extended | BG.overline

const PLAIN: Attributes['extended'] = { underlineStyle: 0, underlineColor: -1, urlId: 0 }

/** A colour of the packed word as SGR parameters; `base` is 30 for text, 40 for the background, 50 for the underline. */
function color(word: number, base: 30 | 40 | 50): string {
  const mode = word & COLOR_MODE
  if (mode === 0) return `${base + 9}`
  if (mode === COLOR_MODE) return `${base + 8};2;${(word >>> 16) & 255};${(word >>> 8) & 255};${word & 255}`
  const index = word & 255
  if (mode === COLOR_256 || base === 50) return `${base + 8};5;${index}`
  return `${index < 8 ? base + index : base + 60 + index - 8}`
}

/** An underline with its shape and colour. */
function underline({ underlineStyle, underlineColor }: Attributes['extended']): string {
  const shape = underlineStyle > 1 ? `4:${underlineStyle}` : '4'
  // -1: the text's own colour.
  return underlineColor !== -1 && underlineColor & COLOR_MODE ? `${shape};${color(underlineColor, 50)}` : shape
}

/** All of a style as one SGR sequence, starting from none. */
function style(fg: number, bg: number, extended: Attributes['extended']): string {
  let out = '\x1b[0'
  if (fg & FG.bold) out += ';1'
  if (bg & BG.dim) out += ';2'
  if (bg & BG.italic) out += ';3'
  if (fg & FG.underline) out += `;${underline(extended)}`
  if (fg & FG.blink) out += ';5'
  if (fg & FG.inverse) out += ';7'
  if (fg & FG.invisible) out += ';8'
  if (fg & FG.strike) out += ';9'
  if (bg & BG.overline) out += ';53'
  if (fg & COLOR_MODE) out += `;${color(fg, 30)}`
  if (bg & COLOR_MODE) out += `;${color(bg, 40)}`
  return `${out}m`
}

/** Writes cells' styles as the least SGR and hyperlink sequences between them. */
export class Pen {
  private fg = 0
  private bg = 0
  private extended = PLAIN
  private target = ';'

  constructor(
    private readonly write: (text: string) => void,
    private readonly linkOf: (id: number) => { id?: string; uri: string } | undefined
  ) {}

  set(fg: number, bg: number, extended: Attributes['extended'] | undefined): void {
    const next = bg & BG.extended && extended ? extended : PLAIN
    if (fg === this.fg && bg === this.bg && next === this.extended) return
    const sameStyle = !((fg ^ this.fg) & FG_STYLE) && !((bg ^ this.bg) & BG_STYLE & ~BG.extended)
    const now = this.extended
    const sameUnderline = !(fg & FG.underline) || next === now || underline(next) === underline(now)
    if (!sameStyle || !sameUnderline) this.write(style(fg, bg, next))
    else {
      const changed = []
      if ((fg ^ this.fg) & COLOR_BITS) changed.push(color(fg, 30))
      if ((bg ^ this.bg) & COLOR_BITS) changed.push(color(bg, 40))
      if (changed.length) this.write(`\x1b[${changed.join(';')}m`)
    }
    if (next.urlId !== now.urlId) {
      // xterm forgets a link with the last row that showed it.
      const link = next.urlId ? this.linkOf(next.urlId) : undefined
      const target = link ? `${link.id ? `id=${link.id}` : ''};${link.uri}` : ';'
      if (target !== this.target) this.write(`\x1b]8;${target}\x1b\\`)
      this.target = target
    }
    this.fg = fg
    this.bg = bg
    this.extended = next
  }

  reset(): void {
    this.set(0, 0, undefined)
  }

  /** The style for what comes next: with the underline's colour, though nothing is underlined yet. */
  leave({ fg, bg, extended }: Attributes): void {
    this.set(fg, bg, extended)
    const { underlineColor } = extended
    if (!(fg & FG.underline) && underlineColor !== -1 && underlineColor & COLOR_MODE) this.write(`\x1b[${color(underlineColor, 50)}m`)
  }
}
