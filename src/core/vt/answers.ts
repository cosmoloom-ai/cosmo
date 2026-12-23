import type { Terminal } from '@xterm/headless'
import type { Emitter } from '../util/emitter'
import { VERSION } from '../version'
import type { VtEvents } from './events'
import type { Keyboard } from './keyboard'
import { appTheme, channels, paletteColor, type Rgb, Theme } from './theme'

/** Modes xterm does not know, kept here so that a program asking (DECRQM) hears the truth. */
const COLOR_SCHEME_REPORT = 2031
const SIZE_REPORT = 2048
const GRAPHEMES = 2027

const NAMED: Record<number, 'fg' | 'bg' | 'cursor'> = { 10: 'fg', 11: 'bg', 12: 'cursor' }

/** `#rgb`, `#rrggbb` or `rgb:r/g/b` with one to four digits each; null for anything else. */
function parseColor(spec: string): Rgb | null {
  const parts = /^rgb:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})$/i.exec(spec)?.slice(1) ?? /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(spec)?.slice(1)
  const short = parts ?? /^#([\da-f])([\da-f])([\da-f])$/i.exec(spec)?.slice(1)
  if (!short) return null
  const byte = (digits: string): string => Math.round((Number.parseInt(digits, 16) / (16 ** digits.length - 1)) * 255).toString(16).padStart(2, '0')
  return `#${short.map(byte).join('')}`
}

const spell = (color: Rgb): string => `rgb:${channels(color).map((v) => v.toString(16).padStart(2, '0').repeat(2)).join('/')}`

/**
 * Answers a program's questions: what terminal this is, its size, its colours, which modes are on. xterm answers the common
 * ones itself (cursor position, status); all of them leave as `reply`.
 */
export class Answers {
  private theme = appTheme()
  /** Colours programs set (OSC 4, 10, 11, 12), by palette number or name. */
  private readonly own = new Map<number | 'fg' | 'bg' | 'cursor', Rgb>()
  private readonly modes = new Set<number>()
  /** A cell in pixels; [0, 0] until a window says. */
  private cell: [number, number] = [0, 0]

  constructor(
    private readonly terminal: Terminal,
    private readonly events: Emitter<VtEvents>,
    keyboard: Keyboard,
    images: boolean
  ) {
    const reply = (text: string): boolean => {
      events.emit('reply', text)
      return true
    }
    const { parser } = terminal
    const asksKind = (params: (number | number[])[]): boolean => !params[0]
    // A VT220 with colours, and with Sixel while images are on.
    parser.registerCsiHandler({ final: 'c' }, (p) => asksKind(p) && reply(images ? '\x1b[?62;22;4c' : '\x1b[?62;22c'))
    parser.registerCsiHandler({ prefix: '>', final: 'c' }, (p) => asksKind(p) && reply('\x1b[>1;10;0c'))
    parser.registerCsiHandler({ prefix: '=', final: 'c' }, (p) => asksKind(p) && reply('\x1bP!|00000000\x1b\\'))
    // Sixel programs ask for the number of colours (1) and the largest image (2).
    parser.registerCsiHandler({ prefix: '?', final: 'S' }, ([what]) => images && (what === 1 || what === 2) && reply(this.sixelLimit(what)))
    parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => reply(`\x1bP>|cosmo ${VERSION}\x1b\\`))
    parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => reply(`\x1b[?${keyboard.modes.kitty}u`))
    parser.registerCsiHandler({ prefix: '?', final: 'n' }, ([what]) => what === 996 && reply(this.colorScheme()))
    parser.registerCsiHandler({ final: 't' }, ([what]) => this.size(what))
    parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, ([mode]) => {
      if (mode === GRAPHEMES) return reply(`\x1b[?${GRAPHEMES};3$y`)
      if (mode === 9001) return reply(`\x1b[?9001;${keyboard.modes.win32 ? 1 : 2}$y`)
      if (mode !== COLOR_SCHEME_REPORT && mode !== SIZE_REPORT) return false
      return reply(`\x1b[?${mode};${this.modes.has(mode) ? 1 : 2}$y`)
    })
    const track = (on: boolean) => (params: (number | number[])[]) => {
      for (const mode of [COLOR_SCHEME_REPORT, SIZE_REPORT]) if (params.includes(mode)) this.modes[on ? 'add' : 'delete'](mode)
      if (on && params.includes(SIZE_REPORT)) this.reportSize()
      return false
    }
    parser.registerCsiHandler({ prefix: '?', final: 'h' }, track(true))
    parser.registerCsiHandler({ prefix: '?', final: 'l' }, track(false))
    parser.registerOscHandler(4, (data) => this.paletteColors(data))
    parser.registerOscHandler(104, (data) => {
      if (!data) for (const key of [...this.own.keys()]) if (typeof key === 'number') this.own.delete(key)
      for (const index of data.split(';')) this.own.delete(Number(index || -1))
      return true
    })
    for (const id of [10, 11, 12]) {
      // `OSC 10 ; a ; b` sets this colour and the next one.
      parser.registerOscHandler(id, (data) => {
        for (const [i, spec] of data.split(';').entries()) if (NAMED[id + i]) this.color(NAMED[id + i]!, `${id + i}`, spec)
        return true
      })
      parser.registerOscHandler(id + 100, () => {
        this.own.delete(NAMED[id]!)
        return true
      })
    }
    parser.registerEscHandler({ final: 'c' }, () => {
      this.own.clear()
      this.modes.clear()
      return false
    })
  }

  getTheme(): Theme {
    return this.theme
  }

  /** Use `theme` from now on. A program that asked for it is told when dark turns to light or back. */
  setTheme(theme: Theme): void {
    const was = Theme.isDark(this.theme)
    this.theme = theme
    if (was !== Theme.isDark(theme) && this.modes.has(COLOR_SCHEME_REPORT)) this.events.emit('reply', this.colorScheme())
  }

  resized(cellWidth: number, cellHeight: number): void {
    this.cell = [cellWidth, cellHeight]
    if (this.modes.has(SIZE_REPORT)) this.reportSize()
  }

  get cellSize(): readonly [number, number] {
    return this.cell
  }

  /** The sequences that bring a fresh terminal to the colours and modes programs set. */
  restore(): string {
    const colors = [...this.own].map(([key, color]) => {
      const code = typeof key === 'number' ? `4;${key}` : Object.keys(NAMED).find((id) => NAMED[Number(id)] === key)
      return `\x1b]${code};${color}\x1b\\`
    })
    return colors.join('') + (this.modes.has(COLOR_SCHEME_REPORT) ? '\x1b[?2031h' : '') + (this.modes.has(SIZE_REPORT) ? '\x1b[?2048h' : '')
  }

  private colorScheme(): string {
    return `\x1b[?997;${Theme.isDark(this.theme) ? 1 : 2}n`
  }

  private sixelLimit(what: 1 | 2): string {
    const { cols, rows } = this.terminal
    const [w, h] = this.cell
    return what === 1 ? '\x1b[?1;0;256S' : w ? `\x1b[?2;0;${cols * w};${rows * h}S` : '\x1b[?2;3;0S'
  }

  private size(what: number | number[] | undefined): boolean {
    const { cols, rows } = this.terminal
    const [w, h] = this.cell
    if (what === 18) this.events.emit('reply', `\x1b[8;${rows};${cols}t`)
    else if (what === 14 && w) this.events.emit('reply', `\x1b[4;${rows * h};${cols * w}t`)
    else if (what === 16 && w) this.events.emit('reply', `\x1b[6;${h};${w}t`)
    return what === 14 || what === 16 || what === 18
  }

  private reportSize(): void {
    const { cols, rows } = this.terminal
    const [w, h] = this.cell
    this.events.emit('reply', `\x1b[48;${rows};${cols};${rows * h};${cols * w}t`)
  }

  private paletteColors(data: string): boolean {
    const parts = data.split(';')
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const index = Number(parts[i])
      if (Number.isInteger(index) && index >= 0 && index < 256) this.color(index, `4;${index}`, parts[i + 1]!)
    }
    return true
  }

  private color(key: number | 'fg' | 'bg' | 'cursor', code: string, spec: string): void {
    if (spec === '?') {
      const now = this.own.get(key) ?? (typeof key === 'number' ? paletteColor(this.theme, key) : this.theme[key])
      return this.events.emit('reply', `\x1b]${code};${spell(now)}\x1b\\`)
    }
    const color = parseColor(spec)
    if (color) this.own.set(key, color)
  }
}
