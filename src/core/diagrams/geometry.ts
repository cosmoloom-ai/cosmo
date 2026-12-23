/** Points and rectangles in diagram units, and an index that finds the rectangles near a place. */

import type { Pos } from './model'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type Side = 'l' | 'r' | 't' | 'b'

export const isSideways = (side: Side): boolean => side === 'l' || side === 'r'

/** Unit vector out of a side. */
export const OUTWARD: Record<Side, Pos> = { l: { x: -1, y: 0 }, r: { x: 1, y: 0 }, t: { x: 0, y: -1 }, b: { x: 0, y: 1 } }

export const Rect = {
  right: (r: Rect): number => r.x + r.w,
  bottom: (r: Rect): number => r.y + r.h,
  center: (r: Rect): Pos => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 }),
  around: (c: Pos, w: number, h: number): Rect => ({ x: c.x - w / 2, y: c.y - h / 2, w, h }),
  /** The rectangle two points span. */
  spanning: (a: Pos, b: Pos): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }),
  contains: (r: Rect, x: number, y: number): boolean => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h,
  inflate: (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m }),
  intersects: (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h,
  union(a: Rect, b: Rect): Rect {
    const x = Math.min(a.x, b.x)
    const y = Math.min(a.y, b.y)
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
  },
  /** Bounding box of all; null when there are none. */
  bounds: (rects: Iterable<Rect>): Rect | null => {
    let all: Rect | null = null
    for (const r of rects) all = all ? Rect.union(all, r) : r
    return all
  },
  /** Area both cover. */
  overlap: (a: Rect, b: Rect): number =>
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)),
}

export const distance = (a: Pos, b: Pos): number => Math.hypot(b.x - a.x, b.y - a.y)

const CELL = 200

/** Rectangles by the cells of a coarse grid they touch: "what is near here" without looking at all of them. */
export class RectIndex {
  readonly rects: Rect[] = []
  private readonly cells = new Map<number, number[]>()
  private seen = new Uint32Array(64)
  private query = 0

  constructor(rects: Iterable<Rect> = []) {
    for (const r of rects) this.add(r)
  }

  /** Adds a rectangle; its number is its place in `rects`. */
  add(r: Rect): number {
    const i = this.rects.push(r) - 1
    this.eachCell(r, (key) => {
      const cell = this.cells.get(key)
      if (cell) cell.push(i)
      else this.cells.set(key, [i])
    })
    return i
  }

  /** Calls `visit` once with every rectangle that overlaps `area`. */
  near(area: Rect, visit: (r: Rect, i: number) => void): void {
    if (this.seen.length < this.rects.length) this.seen = new Uint32Array(this.rects.length * 2)
    const query = ++this.query
    this.eachCell(area, (key) => {
      const cell = this.cells.get(key)
      if (!cell) return
      for (const i of cell) {
        if (this.seen[i] === query) continue
        this.seen[i] = query
        const r = this.rects[i]!
        if (r.x <= area.x + area.w && area.x <= r.x + r.w && r.y <= area.y + area.h && area.y <= r.y + r.h) visit(r, i)
      }
    })
  }

  private eachCell(r: Rect, visit: (key: number) => void): void {
    const x1 = Math.floor((r.x + r.w) / CELL)
    const y1 = Math.floor((r.y + r.h) / CELL)
    for (let cx = Math.floor(r.x / CELL); cx <= x1; cx++) for (let cy = Math.floor(r.y / CELL); cy <= y1; cy++) visit(cx * 0x100000 + cy)
  }
}
