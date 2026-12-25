import { isSideways, OUTWARD, Rect, type Side } from '../geometry'
import type { Pos } from '../model'
import type { Outline, RouteBox } from './types'

/** Half the room a stick figure takes. */
const FIGURE_HALF = 22

/** The corners of outlines with straight edges; null for the others. Boxes are drawn with these too. */
export function corners(outline: Outline, { x, y, w, h }: Rect): Pos[] | null {
  const [right, bottom, cx, cy] = [x + w, y + h, x + w / 2, y + h / 2]
  const path = (...points: [number, number][]): Pos[] => points.map(([px, py]) => ({ x: px, y: py }))
  switch (outline) {
    case 'diamond':
      return path([cx, y], [right, cy], [cx, bottom], [x, cy])
    case 'hexagon':
      return path([x + 20, y], [right - 20, y], [right, cy], [right - 20, bottom], [x + 20, bottom], [x, cy])
    case 'parallelogram':
      return path([x + 18, y], [right, y], [right - 18, bottom], [x, bottom])
    case 'trapezoid':
      return path([x, y], [right, y], [right - 18, bottom], [x + 18, bottom])
    case 'chevron':
      return path([x, y], [right - 18, y], [right, cy], [right - 18, bottom], [x, bottom], [x + 18, cy])
    case 'ribbon':
      return path([x, y], [right, y], [right - 14, cy], [right, bottom], [x, bottom], [x + 14, cy])
    case 'tag':
      return path([x, y], [right - 14, y], [right, cy], [right - 14, bottom], [x, bottom])
    case 'triangle':
      return path([cx, y], [right, bottom], [x, bottom])
    case 'factory': {
      const teeth = [0, 1, 2].flatMap((i): [number, number][] => [[x + (i * w) / 3, y + 22], [x + ((i + 1) * w) / 3, y + 2]])
      return path([x, bottom], ...teeth, [right, bottom])
    }
    default:
      return null
  }
}

/** The part of a box that its lines meet: a symbol has its name below it. */
export const faceOf = ({ r, core }: Pick<RouteBox, 'r' | 'core'>): Rect => core ?? r

/**
 * Where an edge that meets side `side` of box `b` at `p` first touches the drawn outline, so that arrow heads sit on the border of
 * diamonds, ellipses, pills and hexagons instead of floating beside them.
 */
export function onOutline(p: Pos, side: Side, b: Rect, outline: Outline): Pos {
  if (outline === 'rect' || b.w <= 0 || b.h <= 0) return p
  const c = Rect.center(b)
  const sideways = isSideways(side)
  const points = corners(outline, b)
  if (points) return cast(p, side, points) ?? p
  /** Half the box along the way in, and along the side. */
  const [deep, long] = sideways ? [b.w / 2, b.h / 2] : [b.h / 2, b.w / 2]
  const off = Math.min(long, Math.abs(sideways ? p.y - c.y : p.x - c.x))
  const depth = outlineDepth(outline, deep, long, off, side)
  return { x: p.x - OUTWARD[side].x * depth, y: p.y - OUTWARD[side].y * depth }
}

/** Where an edge that comes to `p` on a side of a box ends: on its outline, or on the symbol in it; below that stands its name. */
export function meets(p: Pos, side: Side, box: RouteBox): Pos {
  const { r, core, outline } = box
  if (!core) return onOutline(p, side, r, outline)
  if (side === 'b' && Rect.bottom(r) > Rect.bottom(core) + 1) return { x: p.x, y: Rect.bottom(r) }
  const at = isSideways(side) ? { x: side === 'l' ? core.x : Rect.right(core), y: p.y } : { x: p.x, y: side === 't' ? core.y : Rect.bottom(core) }
  return onOutline(at, side, core, outline)
}

/** The first edge of a polygon on the way in from `p`. */
function cast(p: Pos, side: Side, points: readonly Pos[]): Pos | null {
  const sideways = isSideways(side)
  const along = (q: Pos): number => (sideways ? q.y : q.x)
  const inward = (q: Pos): number => (sideways ? q.x : q.y)
  const sign = side === 'l' || side === 't' ? 1 : -1
  const at = Math.min(Math.max(along(p), Math.min(...points.map(along))), Math.max(...points.map(along)))
  let first: number | null = null
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]!
    const [from, to] = [along(a), along(b)]
    if (Math.min(from, to) > at || Math.max(from, to) < at) return
    const meets = from === to ? [inward(a), inward(b)] : [inward(a) + ((at - from) / (to - from)) * (inward(b) - inward(a))]
    for (const m of meets) if (first === null || m * sign < first * sign) first = m
  })
  return first === null ? null : sideways ? { x: first, y: p.y } : { x: p.x, y: first }
}

/** How far inside the box edge the outline is, `off` from the middle of the side. */
function outlineDepth(outline: Outline, deep: number, long: number, off: number, side: Side): number {
  switch (outline) {
    case 'ellipse':
      return deep * (1 - Math.sqrt(1 - (off / long) ** 2))
    case 'pill': {
      const radius = Math.min(deep, long)
      const beyond = Math.max(0, off - (long - radius))
      return radius - Math.sqrt(radius * radius - beyond * beyond)
    }
    case 'document':
      return side === 'b' ? 7 : 0
    case 'figure':
      return isSideways(side) ? Math.max(0, deep - FIGURE_HALF) : 0
    default:
      return 0
  }
}

/** Where the way from the middle of a box to `to` leaves its outline. */
export function leaves(box: Pick<RouteBox, 'r' | 'core' | 'outline'>, to: Pos): Pos {
  const face = faceOf(box)
  const c = Rect.center(face)
  const [dx, dy] = [to.x - c.x, to.y - c.y]
  if (!dx && !dy) return c
  const round = box.outline === 'ellipse'
  const points = corners(box.outline, face)
  if (round) {
    const scale = 1 / Math.hypot(dx / (face.w / 2), dy / (face.h / 2))
    return { x: c.x + dx * scale, y: c.y + dy * scale }
  }
  if (points) {
    let reach = Infinity
    points.forEach((a, i) => {
      const b = points[(i + 1) % points.length]!
      const [ex, ey] = [b.x - a.x, b.y - a.y]
      const cross = dx * ey - dy * ex
      if (!cross) return
      const t = ((a.x - c.x) * ey - (a.y - c.y) * ex) / cross
      const u = ((a.x - c.x) * dy - (a.y - c.y) * dx) / cross
      if (t > 0 && u >= 0 && u <= 1) reach = Math.min(reach, t)
    })
    if (Number.isFinite(reach)) return { x: c.x + dx * reach, y: c.y + dy * reach }
  }
  const scale = Math.min(dx ? face.w / 2 / Math.abs(dx) : Infinity, dy ? face.h / 2 / Math.abs(dy) : Infinity)
  // Downwards out of a symbol the line begins below its name.
  const at = { x: c.x + dx * scale, y: c.y + dy * scale }
  const below = Rect.bottom(box.r)
  return box.core && dy > 0 && at.y >= Rect.bottom(face) - 0.5 ? { x: c.x + (dx * (below - c.y)) / dy, y: below } : at
}
