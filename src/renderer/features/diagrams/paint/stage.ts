import type { Size } from '../../../../core/diagrams/model'
import type { DrawnPart } from '../engine/drawn'
import type { View } from '../model/view'
import type { Look } from './look'
import { type Context, paint } from './paint'
import { Tiles } from './tiles'

/** Milliseconds of each frame for painting tiles; the rest is for the browser and for what the user does. */
const BUDGET = 5
/** After this long without a change the size counts as settled, and is painted sharp. */
const SETTLE_MS = 110
const GRID = 24

/** Paints over the drawing, in points of the screen. */
export type PaintOver = (ctx: Context, view: View) => boolean | void

/**
 * The canvas: the drawing in tiles, what is being moved above it, and over both what belongs to the hand (the selection, guides). It
 * paints only when something changed.
 */
export class Stage {
  view: View = { x: 0, y: 0, zoom: 1 }
  size: Size = { w: 0, h: 0 }
  private ratio = 1
  private readonly ctx: CanvasRenderingContext2D
  private readonly base: Tiles
  private readonly lifted: Tiles
  private parts: readonly DrawnPart[] = []
  /** Parts of the drawing that the hand moves: they are shown above it. */
  private hidden: ReadonlySet<string> = new Set()
  private extra: readonly DrawnPart[] = []
  private offset = { x: 0, y: 0 }
  /** `wait`: the lifted parts are still being painted, so they stay in the drawing · `land`: the drawing has them again and takes over once it is painted. */
  private phase: 'none' | 'wait' | 'up' | 'land' = 'none'
  private frame = 0
  private settledAt = 0
  private grid: { step: number; color: string; pattern: CanvasPattern } | null = null
  over: PaintOver = () => {}
  /** The view moved. */
  onView: () => void = () => {}

  constructor(readonly element: HTMLCanvasElement, private look: Look) {
    this.ctx = element.getContext('2d', { alpha: false })!
    this.base = new Tiles(look)
    this.lifted = new Tiles(look, false)
  }

  dispose(): void {
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = -1
  }

  resize(size: Size, ratio: number): void {
    this.size = size
    this.ratio = ratio
    const [width, height] = [Math.round(size.w * ratio), Math.round(size.h * ratio)]
    if (this.element.width !== width || this.element.height !== height) {
      Object.assign(this.element, { width, height })
      // Setting the size emptied it: paint in the same frame, or it blinks.
      this.draw()
    }
    this.request()
  }

  setLook(look: Look): void {
    this.look = look
    this.base.setLook(look)
    this.lifted.setLook(look)
    this.request()
  }

  setView(view: View): void {
    if (view.zoom !== this.view.zoom) this.settledAt = performance.now() + SETTLE_MS
    this.view = view
    this.onView()
    this.request()
  }

  /** The drawing changed. What was lifted goes once this is painted. */
  show(parts: readonly DrawnPart[]): void {
    this.parts = parts
    if (this.phase === 'up' || this.phase === 'wait') return void this.applyHidden()
    this.hidden = new Set()
    this.base.set(parts)
    if (this.extra.length || !this.lifted.isEmpty) this.phase = 'land'
    this.request()
  }

  /** Takes parts out of the drawing to move them; `hide`: those that are drawn anew at every step (lines to what stays). */
  lift(parts: readonly DrawnPart[], hide: ReadonlySet<string>): void {
    this.lifted.set(parts)
    this.hidden = new Set([...parts.map((part) => part.key), ...hide])
    this.extra = []
    this.offset = { x: 0, y: 0 }
    this.phase = 'wait'
    this.request()
  }

  /** Where the lifted parts are now, with the lines that follow them. */
  move(x: number, y: number, extra: readonly DrawnPart[]): void {
    this.offset = { x, y }
    this.extra = extra
    this.request()
  }

  /** The hand let go. The lifted parts stay where they are until the drawing has them; without a change they go back. */
  drop(changed: boolean): void {
    if (this.phase === 'none') return
    this.phase = 'land'
    if (changed) return
    this.offset = { x: 0, y: 0 }
    this.extra = []
    this.hidden = new Set()
    this.base.set(this.parts)
    this.request()
  }

  private applyHidden(): void {
    this.base.set(this.hidden.size ? this.parts.filter((part) => !this.hidden.has(part.key)) : this.parts)
    this.request()
  }

  request(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0
      this.draw()
    })
  }

  private draw(): void {
    const { ctx, view, ratio, size } = this
    if (!size.w || !size.h) return
    const until = performance.now() + BUDGET
    const settled = performance.now() >= this.settledAt
    const above = { ...view, x: view.x + this.offset.x * view.zoom, y: view.y + this.offset.y * view.zoom }

    let done = this.lifted.isEmpty || this.lifted.work(above, ratio, size.w, size.h, until)
    if (done && this.phase === 'wait') {
      this.phase = 'up'
      this.applyHidden()
    }
    done = this.base.work(view, ratio, size.w, size.h, until) && done

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.fillStyle = this.look.colors.bg
    ctx.fillRect(0, 0, this.element.width, this.element.height)
    this.paintGrid()
    const whole = this.base.draw(ctx, view, ratio, settled)
    if (this.phase === 'land' && whole && !this.hidden.size) {
      this.phase = 'none'
      this.lifted.set([])
      this.extra = []
    }
    if (!this.lifted.isEmpty && !this.lifted.draw(ctx, above, ratio, settled)) done = false
    if (this.extra.length) {
      const scale = view.zoom * ratio
      ctx.setTransform(scale, 0, 0, scale, Math.round(view.x * ratio), Math.round(view.y * ratio))
      for (const part of this.extra) paint(ctx, part.items, this.look, scale)
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.setLineDash([])
    const goesOn = this.over(ctx, view)
    if (!done || !whole || goesOn) this.request()
  }

  /** Dots to move along: every eighth of a hand's width, further apart when the view is far out. */
  private paintGrid(): void {
    const { ctx, view, ratio } = this
    let exact = GRID * view.zoom * ratio
    while (exact < 13 * ratio) exact *= 2
    const step = Math.max(1, Math.round(exact))
    const color = this.look.colors.line_strong
    if (this.grid?.step !== step || this.grid.color !== color) {
      const dot = new OffscreenCanvas(step, step)
      const c = dot.getContext('2d')!
      c.fillStyle = color
      c.beginPath()
      c.arc(ratio, ratio, 0.75 * ratio, 0, Math.PI * 2)
      c.fill()
      this.grid = { step, color, pattern: ctx.createPattern(dot, 'repeat')! }
    }
    const scale = exact / step
    this.grid.pattern.setTransform(new DOMMatrix([scale, 0, 0, scale, view.x * ratio - ratio, view.y * ratio - ratio]))
    ctx.fillStyle = this.grid.pattern
    ctx.fillRect(0, 0, this.element.width, this.element.height)
  }
}
