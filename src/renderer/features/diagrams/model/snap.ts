import { Rect } from '../../../../core/diagrams/geometry'
import type { Pos } from '../../../../core/diagrams/model'

/** A line that shows what a box lines up with. */
export interface Guide {
  from: Pos
  to: Pos
}

/** Points of the screen within which a box is drawn to a line. */
const REACH = 6
export const GRID_STEP = 8

interface Fit {
  by: number
  /** Where on the axis the line is, and the box it comes from. */
  at: number
  other: Rect
}

/** The smallest shift that puts one of `mine` on one of the lines of `others`. */
function nearest(mine: readonly number[], others: readonly Rect[], lines: (r: Rect) => readonly number[], reach: number): Fit | null {
  let best: Fit | null = null
  for (const other of others) for (const at of lines(other)) for (const line of mine) {
    const by = at - line
    if (Math.abs(by) <= reach && (!best || Math.abs(by) < Math.abs(best.by))) best = { by, at, other }
  }
  return best
}

const columns = (r: Rect): number[] => [r.x, r.x + r.w / 2, r.x + r.w]
const rows = (r: Rect): number[] => [r.y, r.y + r.h / 2, r.y + r.h]
const onGrid = (v: number): number => Math.round(v / GRID_STEP) * GRID_STEP

/** Where `box` comes to rest: in line with a box near it, else on the grid. Returns the shift, and the lines to show. */
export function snapMove(box: Rect, others: readonly Rect[], zoom: number): { dx: number; dy: number; guides: Guide[] } {
  const reach = REACH / zoom
  const x = nearest(columns(box), others, columns, reach)
  const y = nearest(rows(box), others, rows, reach)
  const dx = x?.by ?? onGrid(box.x) - box.x
  const dy = y?.by ?? onGrid(box.y) - box.y
  const moved = { ...box, x: box.x + dx, y: box.y + dy }
  const guides: Guide[] = []
  if (x) {
    const all = Rect.union(moved, x.other)
    guides.push({ from: { x: x.at, y: all.y }, to: { x: x.at, y: all.y + all.h } })
  }
  if (y) {
    const all = Rect.union(moved, y.other)
    guides.push({ from: { x: all.x, y: y.at }, to: { x: all.x + all.w, y: y.at } })
  }
  return { dx, dy, guides }
}

/** The same for one edge that is being pulled: `line` is where it is on its axis. */
export function snapLine(line: number, others: readonly Rect[], axis: 'x' | 'y', zoom: number): number {
  return line + (nearest([line], others, axis === 'x' ? columns : rows, REACH / zoom)?.by ?? onGrid(line) - line)
}
