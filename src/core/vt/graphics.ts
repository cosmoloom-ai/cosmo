import type { IMarker } from '@xterm/headless'
import { ImageStream, type ImageProtocol, iterm2Size, sequence, sixelSize, STORAGE_LIMIT_BYTES } from '../inline_images'
import type { Emitter } from '../util/emitter'
import type { VtEvents } from './events'
import { KittyImages, placementOrigin } from './kitty'
import { placementKeys } from './kitty/image'
import type { Embedded } from './snapshot'
import { type Emulator, parse } from './xterm'

/** Most image data a snapshot carries. */
const RESTORE_BUDGET = 32 << 20
/** A cell in pixels while no window said: what the image addon takes too. */
const CELL = [7, 14] as const

/** A Sixel or iTerm2 image on a screen: kept as it came, to be sent again to a window that attaches later. */
interface Picture {
  marker: IMarker
  column: number
  columns: number
  rows: number
  sequence: Uint8Array
  screen: 'normal' | 'alternate'
}

/** The images in a terminal nobody draws: where the cursor goes after them, answers for programs, and what a new window needs. */
export class Graphics {
  private readonly stream = new ImageStream()
  private readonly kitty: KittyImages
  private pictures: Picture[] = []

  constructor(
    private readonly emulator: Emulator,
    events: Emitter<VtEvents>,
    private readonly knownCellSize: () => readonly [number, number]
  ) {
    const { terminal } = emulator
    this.kitty = new KittyImages({
      terminal,
      cellSize: () => this.cellSize(),
      reply: (text) => events.emit('reply', text),
      moveCursor: (rows, column) => this.say('\x1bD'.repeat(rows) + `\x1b[${column + 1}G`),
      changed: () => {}
    })
    // Clearing the screen clears its images; a reset all of them.
    terminal.parser.registerCsiHandler({ final: 'J' }, ([what]) => {
      if (what === 2) this.clearScreen()
      return false
    })
    terminal.parser.registerEscHandler({ final: 'c' }, () => {
      this.kitty.clear()
      this.hide(() => true)
      return false
    })
  }

  write(bytes: Uint8Array): void {
    this.stream.feed(
      bytes,
      (part) => parse(this.emulator, part),
      (protocol, body) => this.image(protocol, body)
    )
  }

  /** The image data for the start of a snapshot. */
  restore(): string {
    return this.kitty.restore(RESTORE_BUDGET)
  }

  /** What shows images on a screen, by row from the top of the history. */
  placed(screen: 'normal' | 'alternate'): Map<number, Embedded[]> {
    const rows = new Map<number, Embedded[]>()
    const add = (row: number, embedded: Embedded): void => void (rows.get(row)?.push(embedded) ?? rows.set(row, [embedded]))
    let budget = RESTORE_BUDGET
    for (const picture of this.pictures.toReversed()) {
      budget -= picture.sequence.length
      if (picture.screen === screen && budget >= 0) add(picture.marker.line, picture)
    }
    for (const placed of rows.values()) placed.reverse()
    for (const placement of this.kitty.placements(screen)) {
      // One that hangs on another needs that one first: they go together.
      let root = placement
      while (root.at && 'parent' in root.at) root = root.at.parent
      const origin = placementOrigin(root)
      if (origin) add(origin.row, { column: origin.column, sequence: `\x1b_Ga=p,C=1,q=2,${placementKeys(placement)}\x1b\\` })
    }
    return rows
  }

  private cellSize(): readonly [number, number] {
    const size = this.knownCellSize()
    return size[0] && size[1] ? size : CELL
  }

  private say(text: string): void {
    parse(this.emulator, Buffer.from(text))
  }

  private image(protocol: ImageProtocol, body: Uint8Array): void {
    if (protocol === 'kitty') return this.kitty.command(body)
    const { terminal } = this.emulator
    const cell = this.cellSize()
    const size = protocol === 'sixel' ? sixelSize(body) : iterm2Size(body, [terminal.cols * cell[0], terminal.rows * cell[1]], cell)
    if (!size) return
    const { type, cursorX } = terminal.buffer.active
    const column = Math.min(cursorX, terminal.cols - 1)
    const picture = { column, columns: Math.ceil(size[0] / cell[0]), rows: Math.ceil(size[1] / cell[1]), sequence: sequence(body), screen: type }
    this.keep({ ...picture, marker: terminal.registerMarker(0)! })
    // The cursor ends on the image's last row, in the column it started in.
    this.say('\x1bD'.repeat(Math.min(picture.rows - 1, 2 * terminal.rows)))
  }

  private keep(picture: Picture): void {
    const { line } = picture.marker
    const covered = (p: Picture): boolean =>
      p.screen === picture.screen &&
      p.marker.line >= line &&
      p.marker.line + p.rows <= line + picture.rows &&
      p.column >= picture.column &&
      p.column + p.columns <= picture.column + picture.columns
    this.hide(covered)
    this.pictures.push(picture)
    let size = this.pictures.reduce((sum, p) => sum + p.sequence.length, 0)
    const oldest: Picture[] = []
    for (const p of this.pictures) {
      if (size <= STORAGE_LIMIT_BYTES) break
      size -= p.sequence.length
      oldest.push(p)
    }
    this.hide((p) => oldest.includes(p))
    picture.marker.onDispose(() => (this.pictures = this.pictures.filter((p) => p !== picture)))
  }

  private hide(match: (p: Picture) => boolean): void {
    for (const picture of this.pictures.filter(match)) picture.marker.dispose()
  }

  private clearScreen(): void {
    this.kitty.clearScreen()
    const { type, baseY } = this.emulator.terminal.buffer.active
    this.hide((p) => p.screen === type && p.marker.line + p.rows > baseY)
  }
}
