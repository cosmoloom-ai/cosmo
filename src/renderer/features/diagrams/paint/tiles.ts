import { Rect, RectIndex } from '../../../../core/diagrams/geometry'
import type { DrawnPart } from '../engine/drawn'
import type { View } from '../model/view'
import type { Look } from './look'
import { type Context, paint } from './paint'

/** Pixels of a tile's side. */
const TILE = 1024
/** Pixels of the longer side of the picture that stands in where nothing sharp is ready. */
const OVERVIEW = 2048
/** A size whose tiles are so small now that more than these are in view is of no use for this one. */
const MOST_IN_VIEW = 64
/** Tiles kept beyond those on screen, for panning back. */
const SPARE = 10

interface Tile {
  /** null: nothing is drawn there. */
  canvas: OffscreenCanvas | null
  stale: boolean
}

/** The drawing at one size, in tiles. */
class Level {
  readonly tiles = new Map<string, Tile>()
  constructor(readonly scale: number) {}

  isFineFor(area: Rect): boolean {
    const size = TILE / this.scale
    return (area.w / size + 1) * (area.h / size + 1) <= MOST_IN_VIEW
  }

  /** The tiles that touch `area` (diagram units), by their column and row. */
  *within(area: Rect): Generator<[number, number]> {
    const size = TILE / this.scale
    for (let row = Math.floor(area.y / size); row * size < area.y + area.h; row++) for (let column = Math.floor(area.x / size); column * size < area.x + area.w; column++) yield [column, row]
  }
}

const areaOf = (level: Level, column: number, row: number): Rect => {
  const size = TILE / level.scale
  return { x: column * size, y: row * size, w: size, h: size }
}

/**
 * A drawing kept as pictures: panning and zooming only move them, and what changed is painted anew a few milliseconds per frame. While
 * the size changes, the pictures of the last one are stretched.
 */
export class Tiles {
  private parts: readonly DrawnPart[] = []
  private index = new RectIndex()
  private level: Level | null = null
  private before: Level | null = null
  private overview: Level | null = null
  /** What all of it takes; outside there is nothing to paint. */
  private extent: Rect | null = null
  private pool: OffscreenCanvas[] = []
  /** The tile that is being painted, over several frames when there is much on it. */
  private begun: { level: Level; key: string; canvas: OffscreenCanvas | null; inside: number[]; at: number; stale: boolean } | null = null
  private look: Look

  constructor(look: Look, private readonly hasOverview = true) {
    this.look = look
  }

  setLook(look: Look): void {
    this.look = look
    this.giveUp()
    for (const level of [this.level, this.before, this.overview]) for (const tile of level?.tiles.values() ?? []) tile.stale = true
  }

  /** What to show from now on; only where it differs from before anything is painted again. */
  set(parts: readonly DrawnPart[]): void {
    this.giveUp()
    const old = new Map(this.parts.map((part) => [part.key, part]))
    const moved: Rect[] = []
    for (const part of parts) {
      const was = old.get(part.key)
      old.delete(part.key)
      if (was && was.hash === part.hash) continue
      moved.push(part.bounds)
      if (was) moved.push(was.bounds)
    }
    for (const gone of old.values()) moved.push(gone.bounds)
    this.parts = parts
    this.index = new RectIndex(parts.map((part) => part.bounds))
    this.extent = Rect.bounds(parts.map((part) => part.bounds))
    this.spoil(moved)
    this.fitOverview()
  }

  get isEmpty(): boolean {
    return this.parts.length === 0
  }

  private spoil(areas: readonly Rect[]): void {
    for (const level of [this.level, this.before, this.overview]) {
      if (!level) continue
      for (const area of areas) for (const [column, row] of level.within(area)) {
        const tile = level.tiles.get(`${column} ${row}`)
        if (tile) tile.stale = true
      }
    }
  }

  private fitOverview(): void {
    if (!this.hasOverview) return
    const all = this.extent
    if (!all) return void (this.overview = null)
    // Powers of two: it stays the same while the drawing grows a little.
    const scale = 2 ** Math.floor(Math.log2(Math.min(1, OVERVIEW / Math.max(all.w, all.h, 1))))
    if (this.overview?.scale !== scale) this.overview = new Level(scale)
  }

  /** Draws what is in view; true when all of it is sharp and up to date. `settled`: the size will stay. */
  draw(ctx: Context, view: View, ratio: number, settled: boolean): boolean {
    const scale = view.zoom * ratio
    if (!this.level || (settled && this.level.scale !== scale)) {
      if (this.level) this.before = this.level
      this.level = new Level(scale)
    }
    const level = this.level
    const [ox, oy] = [Math.round(view.x * ratio), Math.round(view.y * ratio)]
    const area = { x: -ox / scale, y: -oy / scale, w: ctx.canvas.width / scale, h: ctx.canvas.height / scale }
    let whole = level.scale === scale
    if (!whole && !level.isFineFor(area)) {
      this.standIn(ctx, area, scale, ox, oy)
      return false
    }
    for (const [column, row] of level.within(area)) {
      const tile = level.tiles.get(`${column} ${row}`)
      if (!tile || tile.stale) whole = false
      if (tile) this.place(ctx, level, column, row, tile, scale, ox, oy)
      else this.standIn(ctx, areaOf(level, column, row), scale, ox, oy)
    }
    if (whole) this.before = null
    return whole
  }

  private place(ctx: Context, level: Level, column: number, row: number, { canvas }: Tile, scale: number, ox: number, oy: number): void {
    if (!canvas) return
    const size = (TILE * scale) / level.scale
    // Edges on whole pixels: neither a gap nor an overlap between two tiles.
    const [left, top, right, bottom] = [Math.round(column * size) + ox, Math.round(row * size) + oy, Math.round((column + 1) * size) + ox, Math.round((row + 1) * size) + oy]
    ctx.drawImage(canvas, left, top, right - left, bottom - top)
  }

  /** What is not painted yet, from the last size or the overview. */
  private standIn(ctx: Context, wanted: Rect, scale: number, ox: number, oy: number): void {
    const { extent } = this
    if (!extent || !Rect.intersects(wanted, extent)) return
    const [x, y] = [Math.max(wanted.x, extent.x), Math.max(wanted.y, extent.y)]
    const area = { x, y, w: Math.min(Rect.right(wanted), Rect.right(extent)) - x, h: Math.min(Rect.bottom(wanted), Rect.bottom(extent)) - y }
    const source = [this.before, this.overview].find((level) => level?.isFineFor(area) && [...level.within(area)].every(([column, row]) => level.tiles.has(`${column} ${row}`)))
    if (!source) return
    ctx.save()
    ctx.beginPath()
    ctx.rect(Math.round(area.x * scale) + ox, Math.round(area.y * scale) + oy, Math.ceil(area.w * scale), Math.ceil(area.h * scale))
    ctx.clip()
    for (const [column, row] of source.within(area)) this.place(ctx, source, column, row, source.tiles.get(`${column} ${row}`)!, scale, ox, oy)
    ctx.restore()
  }

  /** Paints tiles until `until`: those in view first, then the overview. True when nothing is left to do. */
  work(view: View, ratio: number, width: number, height: number, until: number): boolean {
    const level = this.level
    if (!level) return true
    const area = { x: -view.x / view.zoom, y: -view.y / view.zoom, w: width / view.zoom, h: height / view.zoom }
    let shown = 0
    if (level.scale === view.zoom * ratio) {
      for (const [column, row] of level.within(area)) {
        shown++
        const isNew = !level.tiles.has(`${column} ${row}`)
        if (!this.refresh(level, column, row, until)) return false
        // Another picture stands in for a new tile, so there is time: the graphics card has the work of what is painted here still before it.
        if (isNew && this.before) return false
      }
      this.forget(level, area, shown + SPARE)
    }
    if (this.overview && this.extent) {
      for (const [column, row] of this.overview.within(this.extent)) {
        if (!this.refresh(this.overview, column, row, until)) return false
      }
    }
    return level.scale === view.zoom * ratio
  }

  /** Brings a tile up to date; false when the time was over before it was done. */
  private refresh(level: Level, column: number, row: number, until: number): boolean {
    const key = `${column} ${row}`
    const tile = level.tiles.get(key)
    if (tile && !tile.stale) {
      // The last used are the last to go.
      level.tiles.delete(key)
      level.tiles.set(key, tile)
      return true
    }
    if (this.begun?.level !== level || this.begun.key !== key) this.begin(level, key, column, row)
    const { canvas, inside } = this.begun!
    const ctx = canvas?.getContext('2d')
    while (ctx && this.begun!.at < inside.length) {
      if (!paint(ctx, this.parts[inside[this.begun!.at++]!]!.items, this.look, level.scale)) this.begun!.stale = true
      if (this.begun!.at < inside.length && performance.now() > until) return false
    }
    this.keep(tile?.canvas)
    level.tiles.delete(key)
    level.tiles.set(key, { canvas, stale: this.begun!.stale })
    this.begun = null
    return true
  }

  /** Starts on a tile. It is painted apart from the one on screen, which stays until this one is done. */
  private begin(level: Level, key: string, column: number, row: number): void {
    this.giveUp()
    const inside: number[] = []
    this.index.near(areaOf(level, column, row), (_r, i) => inside.push(i))
    inside.sort((a, b) => a - b)
    const canvas = inside.length ? (this.pool.pop() ?? new OffscreenCanvas(TILE, TILE)) : null
    if (canvas) {
      const ctx = canvas.getContext('2d')!
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, TILE, TILE)
      ctx.setTransform(level.scale, 0, 0, level.scale, -column * TILE, -row * TILE)
    }
    this.begun = { level, key, canvas, inside, at: 0, stale: false }
  }

  /** What was begun shows something that changed since. */
  private giveUp(): void {
    this.keep(this.begun?.canvas)
    this.begun = null
  }

  private keep(canvas: OffscreenCanvas | null | undefined): void {
    if (canvas && this.pool.length < SPARE) this.pool.push(canvas)
  }

  private forget(level: Level, area: Rect, keep: number): void {
    if (level.tiles.size <= keep) return
    const inView = new Set([...level.within(area)].map(([column, row]) => `${column} ${row}`))
    for (const [key, { canvas }] of level.tiles) {
      if (level.tiles.size <= keep) break
      if (inView.has(key)) continue
      this.keep(canvas)
      level.tiles.delete(key)
    }
  }
}
