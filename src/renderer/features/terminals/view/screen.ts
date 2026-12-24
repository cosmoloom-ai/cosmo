import '@xterm/xterm/css/xterm.css'
import { ImageAddon } from '@xterm/addon-image'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/xterm'
import type { TerminalSettings } from '../../../../core/term_settings'
import { TerminalView, type ViewMessage } from '../../../../core/vt/view'
import type { TerminalKey } from '../../../../shared/terminals'
import { MAC } from '../../../lib/commands'
import { api, follow, live } from '../../../lib/ipc'
import { onTheme } from '../../../lib/theme'
import type { Cell } from './cells'
import { CopyMode, type CopyState } from './copy_mode'
import { Graphics } from './graphics'
import { cellSize, showCursor } from './inside'
import { LINE_KEYS, readPress } from './keys'
import { linkProvider, type Links } from './links'
import { optionsOf, themeOf } from './look'
import { Marks } from './marks'
import { backToPlace, keepPlace } from './places'
import { type Match, search } from './search'
import { drawFast } from './webgl'
import { setZoom, zoomBy } from './zoom'

/** What a terminal's screen tells the view around it. */
export interface ScreenHost {
  /** Its first text is there. */
  ready(): void
  /** Its program ended. */
  ended(success: boolean): void
  copyMode(state: CopyState | null): void
  copied(): void
  openLink(link: string): void
  /** A plain click on a link: what can be done with it. */
  offerLink(link: string, event: MouseEvent): void
  /** How many matches there are, which one is current (from 1, the newest), and whether the search goes on. */
  found(total: number, current: number, done: boolean): void
  find(): void
  focused(focused: boolean): void
}

/** The scroll bar's column. */
const BAR = 12
/** While output comes, a search is done again after this. */
const AGAIN_MS = 500
const FONTS = Promise.all(["13px 'JetBrains Mono'", "bold 13px 'JetBrains Mono'", "13px 'Symbols Nerd Font Mono'"].map((font) => document.fonts.load(font, 'a\ue0b0')))

const bytes = (data: string): Uint8Array => Uint8Array.from(data, (char) => char.charCodeAt(0))
const same = (a: Match, b: Match): boolean => a.from[0] === b.from[0] && a.from[1] === b.from[1]

/** An xterm in a box, showing one terminal of the main process while it exists. React only draws what lies around it. */
export class Screen {
  readonly terminal: Terminal
  readonly marks: Marks
  private readonly view: TerminalView
  private readonly name: string
  /** Of this view alone, also among several windows. */
  private readonly id = crypto.randomUUID()
  private readonly stops: (() => void)[] = []
  private graphics: Graphics | null = null
  private copying: CopyMode | null = null
  private size = ''
  private begun = false
  /** The link under the pointer. */
  private link: string | null = null
  private links!: Links
  private words = ''
  private searching: AbortController | null = null
  private again = 0
  private disposed = false

  constructor(private readonly box: HTMLElement, readonly key: TerminalKey, private settings: TerminalSettings, private readonly host: ScreenHost) {
    this.name = `${key.root} ${key.id}`
    const terminal = (this.terminal = new Terminal(optionsOf(settings, MAC)))
    terminal.loadAddon(new Unicode11Addon())
    if (settings.inline_images) terminal.loadAddon(new ImageAddon())
    terminal.open(box)
    showCursor(terminal)
    this.ground()
    this.view = new TerminalView(terminal, {
      images: settings.inline_images, cellSize: () => cellSize(terminal), imagesChanged: () => this.graphics?.changed(),
      input: (data, binary) => void api.terminals.input(key, binary ? bytes(data) : data).catch(() => {})
    })
    if (this.view.images) this.graphics = new Graphics(terminal, this.view.images)
    this.marks = new Marks(terminal)
    this.stops.push(drawFast(terminal), onTheme(() => this.dress(this.settings)))
    this.listen()
    const sizes = new ResizeObserver(() => this.fit())
    sizes.observe(box)
    this.stops.push(() => sizes.disconnect())
    // Measured with the right font, or every column is off.
    void FONTS.finally(() => this.start())
  }

  private start(): void {
    if (this.disposed) return
    this.fit()
    this.stops.push(follow(live.terminals.screen, { ...this.key, view: this.id }, (update) => {
      if ('patch' in update) this.show(update.patch)
    }))
  }

  dispose(): void {
    this.disposed = true
    if (this.begun) keepPlace(this.name, this.terminal)
    this.searching?.abort()
    clearTimeout(this.again)
    for (const stop of this.stops) stop()
    this.graphics?.dispose()
    this.marks.dispose()
    this.terminal.dispose()
  }

  private show(message: ViewMessage): void {
    this.view.show(message, () => {
      if (this.disposed) return
      if ('seq' in message) void api.terminals.seen(this.id, message.seq).catch(() => {})
      if (message.kind === 'exit') this.host.ended(message.success)
      if (message.kind === 'screen') {
        backToPlace(this.name, this.terminal)
        // A shell that starts says nothing at first.
        if (message.seq > 0) this.begin()
        this.fit(true)
      } else if (message.kind === 'output') this.begin()
      if (this.words) this.searchAgain()
    })
  }

  private begin(): void {
    if (this.begun) return
    this.begun = true
    this.host.ready()
  }

  // ---- size and look --------------------------------------------------------------

  /** Asks for as many columns and rows as fit. The terminal follows when the program has been told. */
  private fit(always = false): void {
    const [width, height] = cellSize(this.terminal)
    const { clientWidth, clientHeight } = this.box
    if (!width || !clientWidth || !clientHeight) return
    const [cols, rows] = [Math.max(Math.floor((clientWidth - BAR) / width), 2), Math.max(Math.floor(clientHeight / height), 1)]
    const size = `${cols} ${rows} ${width} ${height}`
    if (size === this.size && !always) return
    this.size = size
    void api.terminals.resize(this.key, cols, rows, width, height).catch(() => {})
  }

  /** The space around the text has the terminal's own colour. */
  private ground(): void {
    this.box.parentElement!.style.setProperty('--ground', this.terminal.options.theme!.background!)
  }

  /** The settings or the theme changed. */
  dress(settings: TerminalSettings): void {
    const { terminal } = this
    this.settings = settings
    const next = optionsOf(settings, MAC)
    for (const [name, value] of Object.entries(next) as [keyof typeof next, never][]) {
      if (name !== 'theme' && name !== 'allowProposedApi' && terminal.options[name] !== value) terminal.options[name] = value
    }
    terminal.options.theme = themeOf(settings)
    this.ground()
    this.marks.update()
    this.fit()
  }

  // ---- keys and mouse -------------------------------------------------------------

  private listen(): void {
    const { terminal, box, key } = this
    const screen = terminal.element!.querySelector<HTMLElement>('.xterm-screen')!
    terminal.attachCustomKeyEventHandler((event) => this.onKey(event))
    const activate = (event: MouseEvent, link: string): void => {
      if (MAC ? event.metaKey : event.ctrlKey) this.host.openLink(link)
      else if (this.settings.link_actions && !terminal.hasSelection() && event.detail < 2 && terminal.modes.mouseTrackingMode === 'none') this.host.offerLink(link, event)
    }
    const hover = (_event: MouseEvent, link: string): void => void (this.link = link)
    const leave = (): void => void (this.link = null)
    this.links = linkProvider(terminal, (line) => api.terminals.links(key, line), activate, hover, leave)
    this.stops.push(() => this.links.dispose())
    terminal.options.linkHandler = { activate, hover, leave, allowNonHttpProtocols: true }
    // Opening a link is not for the program in the terminal, and starts no selection.
    const forLink = (event: MouseEvent): void => {
      if (this.link && (MAC ? event.metaKey : event.ctrlKey)) event.stopPropagation()
    }
    screen.addEventListener('mousedown', forLink)
    screen.addEventListener('mouseup', forLink)

    let selected = false
    terminal.onSelectionChange(() => (selected = true))
    box.addEventListener('mousedown', () => (selected = false), true)
    // The button may be let go outside.
    const released = (): void => {
      if (selected && !this.copying && this.settings.copy_on_select && terminal.hasSelection()) this.copy(false)
      selected = false
    }
    box.addEventListener('mousedown', () => window.addEventListener('mouseup', () => setTimeout(released), { once: true }))
    terminal.textarea!.addEventListener('focus', () => this.host.focused(true))
    terminal.textarea!.addEventListener('blur', () => this.host.focused(false))
  }

  /** False: the key is dealt with here. */
  private onKey(event: KeyboardEvent): boolean {
    if (event.type !== 'keydown') return event.type !== 'keypress' || !this.copying
    const { terminal, settings } = this
    const taken = (): false => {
      event.preventDefault()
      event.stopPropagation()
      return false
    }
    if (this.copying) {
      this.copying.key(event)
      return taken()
    }
    const { key, code, shiftKey: shift, ctrlKey: ctrl, altKey: alt, metaKey: meta } = event
    // An open menu's, also before the menu has the keyboard: the browser closes it, and no agent is stopped by that.
    if (key === 'Escape' && document.querySelector('[popover="auto"]:popover-open')) return false
    const main = MAC ? meta && !ctrl : ctrl && !meta
    const letter = code.startsWith('Key') ? key.toLowerCase() : ''
    // The browser pastes: its event brings files and pictures, too.
    if (main && !alt && letter === 'v' || shift && !ctrl && key === 'Insert') return false
    if (main && !alt && (MAC || shift) && letter === 'a') {
      terminal.selectAll()
      return taken()
    }
    const copies = main && !alt && letter === 'c' && (MAC || shift || terminal.hasSelection()) || ctrl && key === 'Insert'
    if (copies) {
      if (terminal.hasSelection()) this.copy(true)
      return taken()
    }
    // Ctrl+F alone belongs to the program.
    if (!MAC && ctrl && shift && !alt && letter === 'f') {
      this.host.find()
      return taken()
    }
    const zoom = main ? zoomBy(event, settings) : null
    if (zoom !== null) {
      setZoom(zoom)
      return taken()
    }
    if (shift && !ctrl && !alt && !meta && (key === 'PageUp' || key === 'PageDown') && terminal.buffer.active.type === 'normal') {
      terminal.scrollPages(key === 'PageUp' ? -1 : 1)
      return taken()
    }
    const line = MAC && meta && !ctrl && !alt && !shift ? LINE_KEYS[key] : undefined
    const press = readPress(event, MAC, settings.option_as_alt)
    if (!press) return true
    const typed = line ?? this.view.keyboard.encode(press.key, press.text, press.mods, MAC && !settings.option_as_alt)
    if (!typed) return false
    terminal.input(typed)
    return taken()
  }

  // ---- what menus and buttons do --------------------------------------------------

  /** The link where a button was pressed. The terminal itself looks only when the pointer comes to another cell, not when the text under it changes. */
  async linkAt({ clientX, clientY }: { clientX: number; clientY: number }): Promise<string | null> {
    const { terminal } = this
    const { left, top, width, height } = terminal.element!.querySelector('.xterm-screen')!.getBoundingClientRect()
    const [x, row] = [Math.floor(((clientX - left) / width) * terminal.cols), Math.floor(((clientY - top) / height) * terminal.rows)]
    if (this.link || x < 0 || x >= terminal.cols || row < 0 || row >= terminal.rows) return this.link
    return this.links.at([x, terminal.buffer.active.viewportY + row]).catch(() => null)
  }

  focus(): void {
    this.terminal.focus()
  }

  /** Copies the selection. `done`: it is taken away then. */
  copy(done: boolean): void {
    const text = this.terminal.getSelection()
    if (!text) return
    void navigator.clipboard.writeText(text).then(() => this.host.copied(), () => {})
    if (done) this.terminal.clearSelection()
  }

  toggleCopyMode(): void {
    if (this.copying) return this.copying.leave()
    const { terminal, marks } = this
    // Knows how many rows the history lost since.
    const marker = terminal.registerMarker(-terminal.buffer.active.cursorY)
    let row = marker?.line ?? 0
    const drift = terminal.onWriteParsed(() => {
      if (!marker || marker.isDisposed || marker.line === row) return
      this.copying?.shift(row - marker.line)
      row = marker.line
    })
    this.copying = new CopyMode(terminal, marks, {
      state: (state) => {
        if (!state) {
          this.copying = null
          drift.dispose()
          marker?.dispose()
        }
        this.host.copyMode(state)
      },
      copy: () => this.copy(false), find: () => this.host.find(),
      match: (older) => this.step(older) ? this.marks.current!.from : null
    })
  }

  // ---- search ---------------------------------------------------------------------

  /** Looks for `words` in everything the terminal shows; empty: ends the search. */
  search(words: string): void {
    this.words = words
    clearTimeout(this.again)
    this.again = 0
    this.searching?.abort()
    if (!words) {
      this.searching = null
      this.marks.matches = []
      this.marks.current = null
      return this.marks.update()
    }
    this.look(true)
  }

  private searchAgain(): void {
    this.again ||= window.setTimeout(() => {
      this.again = 0
      if (this.searching) return this.searchAgain()
      this.look(false)
    }, AGAIN_MS)
  }

  /** `first`: goes to the newest match as soon as there is one. */
  private look(first: boolean): void {
    const { marks, terminal } = this
    const stop = (this.searching = new AbortController())
    const length = terminal.buffer.active.length
    const before = marks.current
    if (first) marks.current = null
    void search({ buffer: terminal.buffer.active, cols: terminal.cols }, this.words, stop.signal, (matches, done) => {
      if (!done && !first) return
      marks.matches = matches
      if (first && !marks.current && matches[0]) this.go(this.nearest(matches))
      // Rows that were added below change nothing; those that went at the top moved it.
      else if (done && !first && before) marks.current = matches.find((match) => same(match, before)) ?? (length === terminal.buffer.active.length ? this.nearest(matches) : null)
      marks.update()
      if (done) this.searching = null
      this.host.found(matches.length, marks.current ? matches.indexOf(marks.current) + 1 : 0, done)
    })
  }

  /** The row of the screen the current match is on. */
  matchRow(): number | null {
    const { current } = this.marks
    return current && current.from[1] - this.terminal.buffer.active.viewportY
  }

  /** The newest match that is not below what the user looks at. */
  private nearest(matches: readonly Match[]): Match | null {
    const bottom = this.terminal.buffer.active.viewportY + this.terminal.rows
    return matches.find(({ from }) => from[1] < bottom) ?? matches.at(-1) ?? null
  }

  /** To the next match, round at the ends. */
  step(older: boolean): boolean {
    const { matches, current } = this.marks
    if (!matches.length) return false
    const at = current ? matches.indexOf(current) : -1
    this.go(matches[(at + (older ? 1 : -1) + matches.length) % matches.length]!)
    this.host.found(matches.length, matches.indexOf(this.marks.current!) + 1, !this.searching)
    return true
  }

  private go(match: Match | null): void {
    this.marks.current = match
    this.marks.update()
    if (!match) return
    this.copying?.goTo(match.from)
    this.reveal(match.from)
  }

  /** Scrolls so that a row is in the middle, where nothing lies over it. */
  private reveal([, y]: Cell): void {
    const { terminal } = this
    const { viewportY: top } = terminal.buffer.active
    if (y < top + 3 || y >= top + terminal.rows - 1) terminal.scrollToLine(Math.max(y - Math.floor(terminal.rows / 2), 0))
  }
}
