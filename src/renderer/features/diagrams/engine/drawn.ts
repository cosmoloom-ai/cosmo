import { Rect } from '../../../../core/diagrams/geometry'
import type { Diagram, Pos } from '../../../../core/diagrams/model'
import { curvePath, roundedPath } from '../../../../core/diagrams/scene/painter'
import type { NodeBox, Part, Prim, Route, Scene } from '../../../../core/diagrams/scene/types'

/** Something of a drawing that is painted, moved and replaced as a whole. */
export interface DrawnPart {
  /** `box OrderService`: the same thing in the next drawing has the same key. */
  key: string
  what: Part['what'] | 'all'
  of: string
  items: readonly Prim[]
  bounds: Rect
  /** Of what it looks like: the same hash paints the same. */
  hash: number
}

/** A diagram's drawing as the canvas uses it. */
export interface Drawn {
  parts: DrawnPart[]
  boxes: Map<string, NodeBox>
  /** By the place of the edge in the diagram. */
  routes: Route[]
  extent: Rect
}

/** The room path data takes; the engine writes absolute coordinates only. */
function pathBounds(d: string): Rect {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  let [x, y] = [0, 0]
  const reach = (rx = 0, ry = 0): void => {
    ;[left, right] = [Math.min(left, x - rx), Math.max(right, x + rx)]
    ;[top, bottom] = [Math.min(top, y - ry), Math.max(bottom, y + ry)]
  }
  for (const [, command, numbers] of d.matchAll(/([MLQCA])([^A-Z]*)/g)) {
    const n = numbers!.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
    if (command === 'A') {
      // No arc is more than half of its ellipse: it stays within a radius of both ends.
      const [rx, ry] = [n[0]!, n[1]!]
      reach(rx, ry)
      ;[x, y] = [n[5]!, n[6]!]
      reach(rx, ry)
    } else for (let i = 0; i < n.length; i += 2) {
      ;[x, y] = [n[i]!, n[i + 1]!]
      reach()
    }
  }
  return right < left ? { x: 0, y: 0, w: 0, h: 0 } : { x: left, y: top, w: right - left, h: bottom - top }
}

function boundsOf(item: Prim): Rect {
  switch (item.kind) {
    case 'text':
      return { x: item.x, y: item.y, w: item.w, h: item.size * 1.5 }
    case 'icon':
      return item.r
    default:
      return Rect.inflate(item.kind === 'path' ? pathBounds(item.d) : item.r, (item.stroke?.width ?? 0) / 2 + 1)
  }
}

function hashOf(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return hash >>> 0
}

const drawnPart = (what: DrawnPart['what'], of: string, items: readonly Prim[]): DrawnPart =>
  ({ key: `${what} ${of}`, what, of, items, bounds: Rect.bounds(items.map(boundsOf)) ?? { x: 0, y: 0, w: 0, h: 0 }, hash: hashOf(JSON.stringify(items)) })

export function toDrawn({ items, parts, boxes, routes, extent }: Scene): Drawn {
  const made = parts.length ? parts.map(({ what, of, from, to }) => drawnPart(what, of, items.slice(from, to))) : [drawnPart('all', '', items)]
  return { parts: made, boxes, routes, extent }
}

/** The part of a diagram that shows `nodes` and `edges`: with the boxes at the other ends, which are needed to draw the lines. */
export function around(d: Diagram, nodes: ReadonlySet<string>, edges: ReadonlySet<string>): Diagram {
  const kept = d.edges.filter((e) => edges.has(e.id))
  const ends = new Set([...nodes, ...kept.flatMap((e) => [e.source, e.target])])
  return { ...d, nodes: d.nodes.filter((n) => ends.has(n.id)), edges: kept, model: null }
}

const LAYERS: readonly DrawnPart['what'][] = ['frame', 'line', 'label', 'box', 'ends', 'model', 'all']

/** Parts with some of them replaced, each in its layer; `gone`: ids of what is no longer there. */
export function patched(parts: readonly DrawnPart[], next: readonly DrawnPart[], gone: ReadonlySet<string>): DrawnPart[] {
  const fresh = new Map(next.map((part) => [part.key, part]))
  const again = new Set(next.map((part) => part.of))
  const out: DrawnPart[] = []
  for (const layer of LAYERS) {
    for (const part of parts) {
      if (part.what !== layer || gone.has(part.of)) continue
      const replaced = fresh.get(part.key)
      // It was drawn again, without this layer: a line lost its label.
      if (!replaced && again.has(part.of)) continue
      out.push(replaced ?? part)
      if (replaced) fresh.delete(part.key)
    }
    for (const part of next) if (part.what === layer && fresh.has(part.key)) out.push(part)
  }
  return out
}

/** Corners of lines, as the engine rounds them. */
const CORNER = 7

/** The points of a line one end of which is moved: the corner beside it follows, so that every piece keeps its direction. */
export function stretch({ pts, curve }: Pick<Route, 'pts' | 'curve'>, end: 'source' | 'target', dx: number, dy: number): Pos[] {
  const out = (end === 'source' ? pts : pts.toReversed()).map((p) => ({ ...p }))
  const [first, second] = out
  if (!first || !second) return out
  if (curve) Object.assign(second, { x: second.x + dx, y: second.y + dy })
  else if (out.length > 2 && first.y === second.y) second.y += dy
  else if (out.length > 2 && first.x === second.x) second.x += dx
  Object.assign(first, { x: first.x + dx, y: first.y + dy })
  return end === 'source' ? out : out.toReversed()
}

/** A line with other points, looking as it did. */
export function redrawn(line: DrawnPart, pts: readonly Pos[], curve: boolean): DrawnPart {
  const old = line.items.find((item) => item.kind === 'path' && item.stroke)
  if (old?.kind !== 'path') return line
  return { ...line, items: [{ ...old, d: curve ? curvePath(pts as Pos[]) : roundedPath(pts as Pos[], CORNER) }] }
}
