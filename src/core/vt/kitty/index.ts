import type { IMarker } from '@xterm/headless'
import { type Command, type Control, number, parseCommand, Refused } from './command'
import { type KittyImage, type KittyPlacement, pixels, placementCells, placementKeys, placementOrigin } from './image'
import { ImageStore } from './store'

export { type FrameEdit, type KittyImage, type KittyPlacement, type Pixels, placementCells, placementOrigin, placementPixels } from './image'
export { type Placeholder, placeholderPart, placeholders, type Rect } from './placeholder'

/** What the images need of a terminal, headless or in a window. */
export interface KittyTerminal {
  readonly cols: number
  readonly rows: number
  readonly buffer: { readonly active: { readonly type: 'normal' | 'alternate'; readonly baseY: number; readonly cursorX: number; readonly cursorY: number } }
  registerMarker(offset?: number): IMarker | undefined
}

export interface KittyHost {
  readonly terminal: KittyTerminal
  /** A cell in pixels. */
  cellSize(): readonly [number, number]
  /** An answer for the program. */
  reply(text: string): void
  /** Move the cursor `rows` lines down (scrolling at the bottom) and to `column`. */
  moveCursor(rows: number, column: number): void
  /** Something shown came, went or changed. */
  changed(): void
}

/** How long a frame of an animation is shown when the program does not say, in milliseconds. */
const FRAME_GAP = 40
/** Longest chain of placements that hang on one another. */
const MAX_DEPTH = 8

/**
 * Kitty graphics: the images programs sent and where they are shown, on both screens. No Node here: the window draws from
 * the same class. https://sw.kovidgoyal.net/kitty/graphics-protocol/
 */
export class KittyImages {
  private readonly store: ImageStore
  /** A transmission whose data comes in several commands. */
  private loading: { control: Control; parts: Uint8Array[] } | null = null

  constructor(private readonly host: KittyHost) {
    this.store = new ImageStore(() => host.changed())
  }

  /** One command, as `ImageStream` took it out. */
  command(body: Uint8Array): void {
    const command = parseCommand(body)
    const { control } = command
    const action = control.get('a') ?? 't'
    if (action === 'd') this.delete(control)
    else if (this.loading || 'tTqf'.includes(action)) this.transmit(command)
    else if (action === 'p') this.answer(control, () => this.place(control, this.find(control)))
    else if (action === 'a') this.answer(control, () => this.animate(control, this.find(control)))
    else if (action === 'c') this.answer(control, () => this.compose(control, this.find(control)))
    else this.answer(control, () => refuse('EINVAL: unknown action'))
  }

  /** What a screen shows, in the order it was placed. */
  *placements(screen: 'normal' | 'alternate'): Generator<KittyPlacement> {
    for (const placement of this.store.placements()) if (placement.at && placement.screen === screen) yield placement
  }

  /** What placeholder characters (U+10EEEE) with these ids show; `id` 0: any placement. */
  virtual(image: number, id: number): KittyPlacement | null {
    for (const p of this.store.placements()) if (!p.at && p.image.id === image && (!id || p.id === id)) return p
    return null
  }

  /** The terminal was reset. */
  clear(): void {
    this.loading = null
    this.store.hide(() => true)
    this.store.drop(this.store.ids())
  }

  /** The screen was cleared. */
  clearScreen(): void {
    this.store.hide((p) => this.covers(p, null, null))
  }

  /** The commands that bring the images to a fresh terminal, with what shows them only through characters. */
  restore(budget: number): string {
    const virtual = [...this.store.placements()].filter((p) => !p.at)
    return this.store.restore(budget) + virtual.map((p) => `\x1b_Ga=p,U=1,q=2,${placementKeys(p)}\x1b\\`).join('')
  }

  private transmit({ control, payload }: Command): void {
    const load = (this.loading ??= { control, parts: [] })
    // Later parts only carry data, and may say how quiet to be.
    if (number(control, 'q')) load.control.set('q', control.get('q')!)
    load.parts.push(payload)
    if (control.get('m') === '1') return
    this.loading = null
    this.answer(load.control, () => {
      const action = load.control.get('a')
      if (action === 'f') return this.addFrame(load.control, load.parts)
      const image = pixels(load.control, load.parts)
      if (action === 'q') return
      const stored = this.store.add(number(load.control, 'i'), number(load.control, 'I'), image)
      // An image with a number is told its id.
      if (stored.number) load.control.set('i', String(stored.id))
      if (action === 'T') this.place(load.control, stored)
    })
  }

  private find(control: Control): KittyImage {
    const [id, no] = [number(control, 'i'), number(control, 'I')]
    if (!id && !no) refuse('EINVAL: image ID or number required')
    const image = this.store.find(id, no) ?? refuse('ENOENT: image not found')
    control.set('i', String(image.id))
    return image
  }

  private place(control: Control, image: KittyImage): void {
    const { terminal } = this.host
    const { active } = terminal.buffer
    const [cellWidth, cellHeight] = this.host.cellSize()
    const value = (key: string): number => Math.max(number(control, key), 0)
    const [id, parent, virtual] = [value('p'), value('P'), control.get('U') === '1']
    if (virtual && parent) refuse('EINVAL: virtual placement cannot refer to a parent')
    if (id && parent === image.id && value('Q') === id) refuse('EINVAL: placement cannot be its own parent')
    // The same placement again moves it, and what hangs on it goes.
    if (id) this.store.hide((p) => p.image === image && p.id === id)
    const placement: KittyPlacement = {
      image,
      id,
      at: null,
      columns: value('c'),
      rows: value('r'),
      source: { x: value('x'), y: value('y'), width: value('w'), height: value('h') },
      offset: { x: Math.min(value('X'), cellWidth - 1), y: Math.min(value('Y'), cellHeight - 1) },
      z: number(control, 'z'),
      screen: active.type
    }
    const column = Math.min(active.cursorX, terminal.cols - 1)
    if (parent) placement.at = { parent: this.parent(parent, value('Q')), rows: number(control, 'V'), columns: number(control, 'H') }
    else if (!virtual) placement.at = { marker: terminal.registerMarker(0)!, column }
    this.store.show(placement)
    if (virtual || parent || control.get('C') === '1') return
    const size = placementCells(placement, this.host.cellSize())
    const right = column + size.columns
    const wraps = right >= terminal.cols
    // A program may ask for any number of rows: never more than reach the bottom and scroll a screen.
    this.host.moveCursor(Math.min(size.rows - 1 + (wraps ? 1 : 0), 2 * terminal.rows), wraps ? 0 : right)
  }

  private parent(image: number, id: number): KittyPlacement {
    if (!this.store.find(image, 0)) refuse('ENOPARENT: parent image not found')
    const found = [...this.store.placements()].find((p) => p.image.id === image && (!id || p.id === id))
    if (!found) return refuse('ENOPARENT: parent placement not found')
    let depth = 1
    for (let p = found; p.at && 'parent' in p.at; p = p.at.parent) if (++depth > MAX_DEPTH) refuse('ETOODEEP: parent chain too deep')
    return found
  }

  /** A frame of an animation: a new one, or a change to one that is there. */
  private addFrame(control: Control, parts: Uint8Array[]): void {
    const image = this.find(control)
    const frame = pixels(control, parts)
    if (frame.width > image.width || frame.height > image.height) refuse('EINVAL: frame larger than the image')
    const { gaps, edits } = image
    const [asked, base, gap] = [number(control, 'r'), number(control, 'c'), number(control, 'z')]
    const exists = asked > 0 && asked <= gaps.length
    if (!exists && base > gaps.length) refuse('ENOENT: base frame not found')
    const target = exists ? asked : gaps.push(FRAME_GAP)
    if (gap) gaps[target - 1] = Math.max(gap, 0)
    control.set('r', String(target))
    edits.push({
      kind: 'pixels',
      frame: target,
      made: exists ? null : { base, background: number(control, 'Y') },
      x: number(control, 'x'),
      y: number(control, 'y'),
      replace: control.get('X') === '1',
      pixels: frame
    })
    this.store.touch(image, frame.data.length)
  }

  private animate(control: Control, image: KittyImage): void {
    const { animation, gaps } = image
    const [frame, gap, shown] = [number(control, 'r'), number(control, 'z'), number(control, 'c')]
    const exists = (n: number): boolean => n > 0 && n <= gaps.length
    if (exists(frame) && gap) gaps[frame - 1] = Math.max(gap, 0)
    if (exists(shown)) animation.frame = shown
    animation.state = (['stopped', 'loading', 'running'] as const)[number(control, 's') - 1] ?? animation.state
    // Sent one higher: 1 is for ever.
    if (number(control, 'v')) animation.loops = number(control, 'v') - 1
    this.host.changed()
  }

  /** Draw a part of one frame onto another. */
  private compose(control: Control, image: KittyImage): void {
    const [from, to] = [number(control, 'r'), number(control, 'c')]
    if (from < 1 || from > image.gaps.length) refuse('ENOENT: source frame not found')
    if (to < 1 || to > image.gaps.length) refuse('ENOENT: destination frame not found')
    const [x, y, fromX, fromY] = ['x', 'y', 'X', 'Y'].map((key) => number(control, key)) as [number, number, number, number]
    const [width, height] = [number(control, 'w') || image.width, number(control, 'h') || image.height]
    const fits = (left: number, top: number): boolean => left >= 0 && top >= 0 && left + width <= image.width && top + height <= image.height
    if (!fits(x, y)) refuse('EINVAL: destination rectangle out of bounds')
    if (!fits(fromX, fromY)) refuse('EINVAL: source rectangle out of bounds')
    if (from === to && Math.abs(x - fromX) < width && Math.abs(y - fromY) < height) refuse('EINVAL: source and destination rectangles overlap')
    image.edits.push({ kind: 'copy', frame: to, made: null, from, x, y, from_x: fromX, from_y: fromY, width, height, replace: number(control, 'C') !== 0 })
    this.store.touch(image, 0)
  }

  /** Whether `p` is seen on the screen, in `column` and `row` of it (null: any). */
  private covers(p: KittyPlacement, column: number | null, row: number | null): boolean {
    const { active } = this.host.terminal.buffer
    const origin = placementOrigin(p)
    if (!origin || p.screen !== active.type) return false
    const size = placementCells(p, this.host.cellSize())
    const top = origin.row - active.baseY
    if (top + size.rows <= 0) return false
    return (column === null || (column >= origin.column && column < origin.column + size.columns)) && (row === null || (row >= top && row < top + size.rows))
  }

  private delete(control: Control): void {
    const what = control.get('d') || 'a'
    const kind = what.toLowerCase()
    const { active } = this.host.terminal.buffer
    const [x, y, z, placement] = [number(control, 'x'), number(control, 'y'), number(control, 'z'), number(control, 'p')]
    const id = kind === 'n' ? (this.store.find(0, number(control, 'I'))?.id ?? 0) : number(control, 'i')
    if (kind === 'f') return this.deleteFrames(this.store.find(id, number(control, 'I')), what === 'F')
    const matches: Record<string, (p: KittyPlacement) => boolean> = {
      a: (p) => this.covers(p, null, null),
      i: (p) => p.image.id === id && (!placement || p.id === placement),
      n: (p) => p.image.id === id && (!placement || p.id === placement),
      c: (p) => this.covers(p, active.cursorX, active.cursorY),
      p: (p) => this.covers(p, x - 1, y - 1),
      q: (p) => p.z === z && this.covers(p, x - 1, y - 1),
      x: (p) => this.covers(p, x - 1, null),
      y: (p) => this.covers(p, null, y - 1),
      z: (p) => p.at !== null && p.z === z,
      r: (p) => p.image.id >= x && p.image.id <= y
    }
    const match = matches[kind]
    if (!match) return
    const touched = this.store.hide(match)
    // In upper case the images go too, unless something else shows them.
    if (what === kind) return
    if ((kind === 'i' || kind === 'n') && !placement) touched.add(id)
    if (kind === 'r') for (const other of this.store.ids()) if (other >= x && other <= y) touched.add(other)
    this.store.dropUnused(touched)
  }

  private deleteFrames(image: KittyImage | null, unused: boolean): void {
    if (!image) return
    this.store.dropFrames(image)
    image.animation = { state: 'stopped', loops: 0, frame: 1 }
    this.store.touch(image, 0)
    if (unused) this.store.dropUnused([image.id])
  }

  /** Do what a command asks and tell the program how it went, when it named what to answer about and wants to know. */
  private answer(control: Control, act: () => void): void {
    const named = number(control, 'i') || number(control, 'I')
    let message = 'OK'
    try {
      act()
    } catch (e) {
      if (!(e instanceof Refused)) throw e
      message = e.message
    }
    const quiet = number(control, 'q')
    if (!named || quiet > 1 || (quiet === 1 && message === 'OK')) return
    const keys = ['i', 'I', 'p', ...(control.get('a') === 'f' ? ['r'] : [])].filter((key) => number(control, key))
    this.host.reply(`\x1b_G${keys.map((key) => `${key}=${number(control, key)}`).join(',')};${message}\x1b\\`)
  }
}

function refuse(message: string): never {
  throw new Refused(message)
}
