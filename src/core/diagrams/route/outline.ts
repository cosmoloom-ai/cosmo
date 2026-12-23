import { isSideways, OUTWARD, Rect, type Side } from '../geometry'
import type { Pos } from '../model'
import type { Outline } from './types'

/** Depth of a hexagon's points. */
export const HEXAGON_INSET = 20
/** Half the room a stick figure takes. */
const FIGURE_HALF = 22

/**
 * Where an edge that meets side `side` of box `b` at `p` first touches the drawn outline, so that arrow heads sit on the border of
 * diamonds, ellipses, pills and hexagons instead of floating beside them.
 */
export function onOutline(p: Pos, side: Side, b: Rect, outline: Outline): Pos {
  if (outline === 'rect' || b.w <= 0 || b.h <= 0) return p
  const c = Rect.center(b)
  const sideways = isSideways(side)
  /** Half the box along the way in, and along the side. */
  const [deep, long] = sideways ? [b.w / 2, b.h / 2] : [b.h / 2, b.w / 2]
  const off = Math.min(long, Math.abs(sideways ? p.y - c.y : p.x - c.x))
  const depth = outlineDepth(outline, deep, long, off, sideways)
  return { x: p.x - OUTWARD[side].x * depth, y: p.y - OUTWARD[side].y * depth }
}

/** How far inside the box edge the outline is, `off` from the middle of the side. */
function outlineDepth(outline: Outline, deep: number, long: number, off: number, sideways: boolean): number {
  switch (outline) {
    case 'rect':
      return 0
    case 'diamond':
      return (off / long) * deep
    case 'ellipse':
      return deep * (1 - Math.sqrt(1 - (off / long) ** 2))
    case 'pill': {
      const radius = Math.min(deep, long)
      const beyond = Math.max(0, off - (long - radius))
      return radius - Math.sqrt(radius * radius - beyond * beyond)
    }
    case 'hexagon': {
      if (sideways) return HEXAGON_INSET * (off / long)
      const fromEnd = long - off
      return fromEnd >= HEXAGON_INSET ? 0 : deep * (1 - fromEnd / HEXAGON_INSET)
    }
    case 'figure':
      return sideways ? Math.max(0, deep - FIGURE_HALF) : 0
  }
}
