import type { IBufferCell, Terminal } from '@xterm/xterm'
import { type KittyImage, type KittyImages, type KittyPlacement, placeholderPart, placeholders, placementOrigin, placementPixels } from '../../../../core/vt/kitty'
import { frameAt, Frames } from './frames'
import { cellSize, rowAt } from './inside'

/** Images with an order below this lie under the text's background too. */
const UNDER_BACKGROUND = -1_073_741_824
/** The shortest time between two pictures of an animation. */
const SHORTEST_MS = 16
/** How many cells what stands in for a character of no font covers beside its own. */
const SPILLS = 2

/** Draws Kitty graphics over a terminal's text: what is shown, where the text is now. */
export class Graphics {
  private canvas: HTMLCanvasElement | null = null
  private readonly frames = new Map<KittyImage, Frames>()
  /** When each animation began. */
  private readonly began = new Map<KittyImage, { state: string; at: number }>()
  private timer = 0
  private queued = 0

  constructor(private readonly terminal: Terminal, private readonly images: KittyImages) {
    terminal.onRender(() => {
      if (this.canvas) this.draw()
    })
  }

  /** Something shown came, went or changed. */
  readonly changed = (): void => {
    this.canvas ??= this.addCanvas()
    this.queued ||= requestAnimationFrame(() => {
      this.queued = 0
      this.draw()
    })
  }

  dispose(): void {
    cancelAnimationFrame(this.queued)
    clearTimeout(this.timer)
    this.canvas?.remove()
  }

  private addCanvas(): HTMLCanvasElement {
    const canvas = document.createElement('canvas')
    canvas.dataset.images = ''
    canvas.style.cssText = 'position: absolute; left: 0; top: 0; z-index: 2; pointer-events: none'
    this.terminal.element!.querySelector('.xterm-screen')!.append(canvas)
    return canvas
  }

  private draw(): void {
    const { terminal, canvas } = this
    const cell = cellSize(terminal)
    if (!canvas || !cell[0]) return
    clearTimeout(this.timer)
    const ratio = devicePixelRatio
    const [width, height] = [Math.round(terminal.cols * cell[0] * ratio), Math.round(terminal.rows * cell[1] * ratio)]
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      canvas.style.width = `${width / ratio}px`
      canvas.style.height = `${height / ratio}px`
    }
    const context = canvas.getContext('2d')!
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, width, height)
    const used = new Set<KittyImage>()
    const shown = [...this.images.placements(terminal.buffer.active.type)].sort((a, b) => a.z - b.z)
    const under = shown.filter(({ z }) => z < 0)
    let next = Math.min(...under.map((p) => this.place(context, p, cell, used)))
    if (under.length) this.textOver(context, under, cell)
    next = Math.min(next, this.placeInText(context, cell, used), ...shown.slice(under.length).map((p) => this.place(context, p, cell, used)))
    for (const image of this.frames.keys()) if (!used.has(image)) this.forget(image)
    if (Number.isFinite(next)) this.timer = window.setTimeout(this.changed, Math.max(next, SHORTEST_MS))
  }

  private forget(image: KittyImage): void {
    this.frames.delete(image)
    this.began.delete(image)
  }

  /** The picture an image shows now, and when it shows another. */
  private picture(image: KittyImage, used: Set<KittyImage>): { picture: OffscreenCanvas | null; next: number } {
    used.add(image)
    let frames = this.frames.get(image)
    if (!frames) this.frames.set(image, (frames = new Frames(image, this.changed)))
    const now = performance.now()
    let began = this.began.get(image)
    if (began?.state !== image.animation.state) this.began.set(image, (began = { state: image.animation.state, at: now }))
    const { frame, next } = frameAt(image, now - began!.at)
    return { picture: frames.get(frame), next: next ?? Infinity }
  }

  private place(context: CanvasRenderingContext2D, p: KittyPlacement, cell: readonly [number, number], used: Set<KittyImage>): number {
    const origin = placementOrigin(p)!
    const { width, height } = placementPixels(p, cell)
    const [x, y] = [origin.column * cell[0] + p.offset.x, (origin.row - this.terminal.buffer.active.viewportY) * cell[1] + p.offset.y]
    if (origin.row < 0 || y + height <= 0 || y >= this.terminal.rows * cell[1]) return Infinity
    const { picture, next } = this.picture(p.image, used)
    const { source } = p
    const [w, h] = [Math.min(source.width || p.image.width, p.image.width - source.x), Math.min(source.height || p.image.height, p.image.height - source.y)]
    if (picture && w > 0 && h > 0) context.drawImage(picture, source.x, source.y, w, h, x, y, width, height)
    return next
  }

  /** Images shown through characters: each of these cells is a part of one. */
  private placeInText(context: CanvasRenderingContext2D, cell: readonly [number, number], used: Set<KittyImage>): number {
    const { terminal } = this
    const top = terminal.buffer.active.viewportY
    let next = Infinity
    for (let row = 0; row < terminal.rows; row++) {
      const line = rowAt(terminal, top + row)
      if (!line) continue
      const found = [...placeholders(line)]
      for (const x of this.behind(top + row, found)) {
        context.fillStyle = terminal.options.theme!.background!
        context.fillRect(x * cell[0], row * cell[1], cell[0], cell[1])
      }
      for (const { x, image, placement, row: partRow, column } of found) {
        const [left, y] = [x * cell[0], row * cell[1]]
        const p = this.images.virtual(image, placement)
        const part = p && placeholderPart(p, partRow, column, cell)
        if (!part) continue
        const { picture, next: change } = this.picture(p.image, used)
        next = Math.min(next, change)
        const { source, at } = part
        if (picture) context.drawImage(picture, source.x, source.y, source.width, source.height, left + at.x, y + at.y, at.width, at.height)
      }
    }
    return next
  }

  /** The cells in which the characters of a picture would be seen: their own, and empty ones after them, as no font has them and what stands in for them is wide. */
  private behind(y: number, found: readonly { x: number }[]): Set<number> {
    const cells = new Set(found.map(({ x }) => x))
    const line = found.length > 0 ? this.terminal.buffer.active.getLine(y) : undefined
    for (const { x } of found) {
      for (let next = x + 1; next <= x + SPILLS && !line?.getCell(next)?.getChars().trim(); next++) cells.add(next)
    }
    return cells
  }

  /** The text over images that lie under it. */
  private textOver(context: CanvasRenderingContext2D, under: readonly KittyPlacement[], cell: readonly [number, number]): void {
    const { terminal } = this
    const { viewportY: top } = terminal.buffer.active
    const { fontFamily, fontSize, theme } = terminal.options
    context.textBaseline = 'middle'
    for (const p of under) {
      const origin = placementOrigin(p)!
      const { width, height } = placementPixels(p, cell)
      const [last, right] = [Math.ceil((height + p.offset.y) / cell[1]), Math.min(origin.column + Math.ceil((width + p.offset.x) / cell[0]), terminal.cols)]
      for (let y = Math.max(origin.row, top); y < Math.min(origin.row + last, top + terminal.rows); y++) {
        const line = terminal.buffer.active.getLine(y)
        for (let x = origin.column; x < right; x++) {
          const at = line?.getCell(x)
          if (!at) continue
          const [left, above] = [x * cell[0], (y - top) * cell[1]]
          const [ground, ink] = at.isInverse() ? [colorOf(at, true, theme!) ?? theme!.foreground, colorOf(at, false, theme!) ?? theme!.background] : [colorOf(at, false, theme!), colorOf(at, true, theme!) ?? theme!.foreground]
          if (ground && p.z >= UNDER_BACKGROUND) {
            context.fillStyle = ground
            context.fillRect(left, above, cell[0] * Math.max(at.getWidth(), 1), cell[1])
          }
          if (!at.getChars().trim()) continue
          context.fillStyle = ink!
          context.font = `${at.isItalic() ? 'italic ' : ''}${at.isBold() ? 'bold ' : ''}${fontSize}px ${fontFamily}`
          context.fillText(at.getChars(), left, above + cell[1] / 2)
        }
      }
    }
  }
}

const NAMED = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const
const CUBE = [0, 95, 135, 175, 215, 255]

/** The colour of a cell's text or ground; null for the terminal's own. */
function colorOf(cell: IBufferCell, text: boolean, theme: NonNullable<Terminal['options']['theme']>): string | null {
  const color = text ? cell.getFgColor() : cell.getBgColor()
  if (text ? cell.isFgRGB() : cell.isBgRGB()) return `#${color.toString(16).padStart(6, '0')}`
  if (!(text ? cell.isFgPalette() : cell.isBgPalette())) return null
  if (color < 16) return theme[NAMED[color]!] ?? null
  if (color >= 232) return `rgb(${Array(3).fill(8 + (color - 232) * 10).join()})`
  const at = color - 16
  return `rgb(${[Math.floor(at / 36), Math.floor(at / 6) % 6, at % 6].map((part) => CUBE[part]).join()})`
}
