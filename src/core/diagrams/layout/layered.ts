/** One connected drawing in layers along the flow: down, or to the right. */

import type { Pos, Size } from '../model'
import { crossCoordinates } from './coordinates'
import { layeredGraph, type Layered, type Link } from './graph'
import { orderLayers } from './ordering'
import { fitZoom, screenWidth } from './screen'

export interface Flow {
  horizontal: boolean
  /** Between neighbours on a rank. */
  gap: number
  /** Between ranks (more where labels need it). */
  rankGap: number
  /** Drawings whose zoom to fit a screen is smaller are wrapped into rows, like text. */
  wrapBelow: number
}

export interface Placed {
  /** Top left corner of each box; the drawing starts at (0, 0). */
  at: Pos[]
  size: Size
}

const ROW_GAP = 110

/** The part of the drawing one rank covers. */
interface Band {
  start: number
  end: number
  low: number
  high: number
}

export function layered(sizes: readonly Size[], links: readonly Link[], flow: Flow): Placed {
  const { horizontal } = flow
  const area = sizes.reduce((sum, s) => sum + (s.w + flow.gap) * (s.h + flow.gap), 0)
  // ranks run down a screen's height when the flow goes sideways
  const limit = horizontal ? screenWidth(area) * 0.75 : screenWidth(area)
  const g = layeredGraph(sizes, links, horizontal, flow.gap, limit)
  orderLayers(g)
  const cross = crossCoordinates(g, flow.gap)
  const bands = toBands(g, cross, flow)
  const main = new Float64Array(g.boxes)
  for (let v = 0; v < g.boxes; v++) {
    const band = bands[g.rank[v]!]!
    main[v] = (band.start + band.end - g.size[v]!.main) / 2
    cross[v]! -= g.size[v]!.cross / 2
  }
  wrap(g, bands, main, cross, flow)
  return place(sizes, main, cross, horizontal)
}

function toBands(g: Layered, cross: Float64Array, flow: Flow): Band[] {
  const bands: Band[] = g.layers.map((layer) => {
    const band = { start: 0, end: 0, low: Infinity, high: -Infinity }
    for (const v of layer) {
      if (v >= g.boxes) continue
      const half = g.size[v]!.cross / 2
      band.end = Math.max(band.end, g.size[v]!.main)
      band.low = Math.min(band.low, cross[v]! - half)
      band.high = Math.max(band.high, cross[v]! + half)
    }
    return band
  })
  for (let r = 1; r < bands.length; r++) {
    const above = bands[r - 1]!
    const width = Math.max(above.high, bands[r]!.high) - Math.min(above.low, bands[r]!.low)
    const length = bands[r]!.end
    bands[r]!.start = above.end + flow.rankGap + labelRoom(g.gaps[r - 1]!, width, flow.horizontal)
    bands[r]!.end = bands[r]!.start + length
  }
  return bands
}

/** More room between two ranks: labels side by side, in as many rows as they need, and a little for each line. */
function labelRoom(labels: Layered['gaps'][number], width: number, horizontal: boolean): number {
  const lines = Math.max(0, labels.length - 1) * 4
  const largest = Math.max(0, ...labels.map((l) => l.main))
  const total = labels.reduce((sum, l) => sum + (l.main ? l.cross + 16 : 0), 0)
  const rows = Math.min(4, Math.ceil(total / Math.max(200, width)))
  return Math.min(lines + largest * rows, horizontal ? 420 : 160)
}

/** Cuts a drawing far longer than a screen into rows of ranks, below one another. */
function wrap(g: Layered, bands: readonly Band[], main: Float64Array, cross: Float64Array, flow: Flow): void {
  const size = (rows: Band[][]): Size => {
    const length = Math.max(...rows.map((row) => row.at(-1)!.end - row[0]!.start))
    const breadth = rows.reduce((sum, row) => sum + spread(row), ROW_GAP * (rows.length - 1))
    return flow.horizontal ? { w: length, h: breadth } : { w: breadth, h: length }
  }
  let best = [bands.slice()]
  let zoom = fitZoom(size(best))
  if (zoom >= flow.wrapBelow) return
  for (let k = 2; k <= Math.min(5, bands.length); k++) {
    const rows = balancedRows(bands, k)
    if (fitZoom(size(rows)) > zoom * 1.1) {
      best = rows
      zoom = fitZoom(size(rows))
    }
  }
  const shift = new Map<Band, { main: number; cross: number }>()
  let top = 0
  for (const row of best) {
    const by = { main: -row[0]!.start, cross: top - Math.min(...row.map((b) => b.low)) }
    for (const band of row) shift.set(band, by)
    top += spread(row) + ROW_GAP
  }
  for (let v = 0; v < g.boxes; v++) {
    const by = shift.get(bands[g.rank[v]!]!)!
    main[v]! += by.main
    cross[v]! += by.cross
  }
}

const spread = (row: readonly Band[]): number => Math.max(...row.map((b) => b.high)) - Math.min(...row.map((b) => b.low))

/** The ranks in `k` consecutive rows, the longest as short as possible. */
function balancedRows(bands: readonly Band[], k: number): Band[][] {
  const cut = (limit: number): Band[][] => {
    const rows: Band[][] = []
    for (const band of bands) {
      const row = rows.at(-1)
      if (row && band.end - row[0]!.start <= limit) row.push(band)
      else rows.push([band])
    }
    return rows
  }
  let low = Math.max(...bands.map((b) => b.end - b.start))
  let high = bands.at(-1)!.end - bands[0]!.start
  while (high - low > 1) {
    const middle = (low + high) / 2
    if (cut(middle).length > k) low = middle
    else high = middle
  }
  return cut(high)
}

function place(sizes: readonly Size[], main: Float64Array, cross: Float64Array, horizontal: boolean): Placed {
  const at = sizes.map((_, v) => (horizontal ? { x: main[v]!, y: cross[v]! } : { x: cross[v]!, y: main[v]! }))
  const left = Math.min(...at.map((p) => p.x))
  const top = Math.min(...at.map((p) => p.y))
  const size = { w: 0, h: 0 }
  at.forEach((p, v) => {
    p.x = Math.round(p.x - left)
    p.y = Math.round(p.y - top)
    size.w = Math.max(size.w, p.x + sizes[v]!.w)
    size.h = Math.max(size.h, p.y + sizes[v]!.h)
  })
  return { at, size }
}
