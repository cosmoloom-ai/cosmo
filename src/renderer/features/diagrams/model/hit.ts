import { distance as between, Rect } from '../../../../core/diagrams/geometry'
import { isContainer } from '../../../../core/diagrams/graph'
import { PIN_STUB, pinBox } from '../../../../core/diagrams/hw'
import { Kind } from '../../../../core/diagrams/kinds'
import { Diagram, type Pos } from '../../../../core/diagrams/model'
import { distance } from '../../../../core/diagrams/route/path'
import { terminals } from '../../../../core/diagrams/terminals'
import type { NodeBox, Route } from '../../../../core/diagrams/scene/types'

/** What is at a place of the drawing. */
export type Hit = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | { kind: 'pin'; id: string; pin: string } | null

/** Whether lines can be pulled out of a box by its sides; elsewhere they go from pin to pin, or are messages. */
export const hasSockets = (d: Diagram): boolean => d.kind !== 'uml-sequence' && !Kind.isHardware(Diagram.kind(d))

interface Shown {
  boxes: ReadonlyMap<string, NodeBox>
  routes: readonly Route[]
}

/** Points of the screen from which a line or a pin is caught. */
const LINE_REACH = 6
const PIN_REACH = 7
/** The part of a frame that holds it: its head and its border. The rest belongs to what is inside. */
const FRAME_HEAD = 32
const FRAME_BORDER = 6

/** The pins of parts and the terminals of symbols, where their lines start. */
export function pinsOf(d: Diagram, boxes: ReadonlyMap<string, NodeBox>): { id: string; pin: string; at: Pos }[] {
  return d.nodes.flatMap((n) => {
    const r = boxes.get(n.id)?.r
    if (!r) return []
    if (n.type !== 'part' && n.type !== 'ip') return terminals(n, r).map(({ name, x, y }) => ({ id: n.id, pin: name, at: { x, y } }))
    return pinBox(n).pins.map(({ name, side, x, y }) => {
      const out = { l: [-PIN_STUB, 0], r: [PIN_STUB, 0], t: [0, -PIN_STUB], b: [0, PIN_STUB] }[side]
      return { id: n.id, pin: name, at: { x: r.x + x + out[0]!, y: r.y + y + out[1]! } }
    })
  })
}

/** What lies under `p`: boxes first, then lines and their labels, then frames (by head or border, the innermost first). */
export function hitTest(d: Diagram, { boxes, routes }: Shown, p: Pos, zoom: number, pins: readonly { id: string; pin: string; at: Pos }[] = []): Hit {
  const pin = pins.find(({ at }) => between(at, p) <= PIN_REACH / zoom)
  if (pin) return { kind: 'pin', id: pin.id, pin: pin.pin }
  for (const n of d.nodes.toReversed()) {
    const box = boxes.get(n.id)
    if (box && !box.frame && Rect.contains(box.r, p.x, p.y)) return { kind: 'node', id: n.id }
  }
  const labelled = routes.findIndex(({ label_at: at, label_size: { w, h } }) => at && Rect.contains(Rect.around(at, w, h), p.x, p.y))
  if (labelled >= 0) return { kind: 'edge', id: d.edges[labelled]!.id }
  let nearest = LINE_REACH / Math.min(1, zoom)
  let line: string | null = null
  routes.forEach((route, i) => {
    const away = route.pts.length > 1 ? distance(route, p) : Infinity
    if (away < nearest) [nearest, line] = [away, d.edges[i]!.id]
  })
  if (line !== null) return { kind: 'edge', id: line }
  const frames = [...boxes].filter(([, box]) => box.frame).sort(([, a], [, b]) => b.depth - a.depth)
  for (const [id, { r }] of frames) {
    if (!Rect.contains(Rect.inflate(r, FRAME_BORDER / 2), p.x, p.y)) continue
    if (p.y <= r.y + FRAME_HEAD || !Rect.contains(Rect.inflate(r, -FRAME_BORDER), p.x, p.y)) return { kind: 'node', id }
  }
  return null
}

/** The innermost frame around `p`, but none of `except`. */
export function frameAt(boxes: ReadonlyMap<string, NodeBox>, p: Pos, except: ReadonlySet<string>): string | null {
  const around = [...boxes].filter(([id, { r, frame }]) => frame && !except.has(id) && Rect.contains(r, p.x, p.y))
  return around.sort(([, a], [, b]) => b.depth - a.depth || a.r.w * a.r.h - b.r.w * b.r.h)[0]?.[0] ?? null
}

/** What a frame pulled over the canvas takes in: boxes and lines it touches, frames only when they are all inside. */
export function within(d: Diagram, { boxes, routes }: Shown, area: Rect): { nodes: string[]; edges: string[] } {
  const isInside = (r: Rect): boolean => Rect.contains(area, r.x, r.y) && Rect.contains(area, r.x + r.w, r.y + r.h)
  const nodes = d.nodes.filter((n) => {
    const box = boxes.get(n.id)
    return box && (box.frame || isContainer(n) ? isInside(box.r) : Rect.intersects(box.r, area))
  }).map((n) => n.id)
  const edges = d.edges.filter((_, i) => routes[i]!.pts.length > 1 && routes[i]!.pts.every((p) => Rect.contains(area, p.x, p.y))).map((e) => e.id)
  return { nodes, edges }
}
