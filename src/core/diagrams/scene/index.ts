/**
 * The drawing of a diagram as a display list in diagram units (see `types`). Nodes without a position are drawn at (0, 0): lay a file out
 * (`layout.arrangeForView`) before drawing it.
 */

import { Rect } from '../geometry'
import { ancestors, isContainer, parentMap } from '../graph'
import { cdcCrossings, PIN_STUB, pinBox, type PinBox } from '../hw'
import { Kind } from '../kinds'
import { boxOf } from '../layout/frames'
import { Diagram, type Edge, type Node } from '../model'
import { routeEdges, type EdgeSpec, type PinEnd, type RouteBox } from '../route'
import { buildSequence } from '../sequence'
import { drawEnds, drawLabel, drawLine, edgeStyle, type EdgeStyle } from './edges'
import { drawFrame } from './frames'
import { drawModelCard } from './model_card'
import { drawNode, outline } from './nodes'
import type { Drawing, Opts } from './options'
import { Painter } from './painter'
import type { NodeBox, Part, Route, Scene } from './types'

export type { Opts } from './options'
export * from './types'
export { categoryIcon, nodeGlyph, roleIcon, techLogo } from './glyphs'

/** Pin names and stubs stick out of the boxes of a circuit. */
const PIN_ROOM = PIN_STUB + 14

/** The whole drawing. */
export function build(d: Diagram, opts: Opts): Scene {
  const kind = Diagram.kind(d)
  if (kind === 'uml-sequence') return buildSequence(d, opts)
  const drawing: Drawing = { paint: new Painter(), kind, opts }
  const { paint } = drawing
  const parents = parentMap(d)
  const boxes = new Map<string, NodeBox>(d.nodes.map((n) => [n.id, { r: boxOf(n), frame: isContainer(n), depth: ancestors(parents, n.id).length }]))
  const boxFor = (n: Node): NodeBox => boxes.get(n.id)!
  const parts: Part[] = []
  const draw = (what: Part['what'], of: string, run: () => void): void => {
    const from = paint.items.length
    run()
    if (paint.items.length > from) parts.push({ of, what, from, to: paint.items.length })
  }

  // frames below everything, outer ones below inner ones
  const frames = d.nodes.filter((n) => boxFor(n).frame).sort((a, b) => boxFor(a).depth - boxFor(b).depth)
  for (const f of frames) draw('frame', f.id, () => drawFrame(drawing, f, boxFor(f).r))

  const crossings = cdcCrossings(d)
  const styles = d.edges.map((e) => edgeStyle(e, crossings.get(e.id), opts.t))
  const routes = routeEdges(
    d.nodes.map((n): RouteBox => ({ id: n.id, r: boxFor(n).r, frame: boxFor(n).frame, outline: outline(n) })),
    edgeSpecs(d, styles),
    opts.fast === true,
  )
  const eachEdge = (what: Part['what'], run: (style: EdgeStyle, r: Route) => void): void => routes.forEach((r, i) => draw(what, d.edges[i]!.id, () => run(styles[i]!, r)))
  eachEdge('line', (style, r) => drawLine(paint, style, r))
  // labels hide the lines below them but no box; heads and multiplicities come last, so that no box hides where an edge ends
  eachEdge('label', (style, r) => drawLabel(paint, style, r))
  for (const n of d.nodes) if (!boxFor(n).frame) draw('box', n.id, () => drawNode(drawing, n, boxFor(n).r))
  eachEdge('ends', (style, r) => drawEnds(paint, style, r))

  const all = Rect.bounds([...boxes.values()].map((b) => b.r)) ?? { x: 0, y: 0, w: 0, h: 0 }
  const isModel = kind === 'nn-architecture' && (d.model != null || d.nodes.some((n) => n.type === 'layer' || n.type === 'block'))
  const extents = [all, ...routes.flatMap(extentOf)]
  if (isModel) draw('model', '', () => extents.push(drawModelCard(drawing, d, all)))
  const extent = Rect.bounds(extents)!
  return { items: paint.items, parts, boxes, routes, extent: Kind.isHardware(kind) ? Rect.inflate(extent, PIN_ROOM) : extent }
}

function edgeSpecs(d: Diagram, styles: readonly EdgeStyle[]): EdgeSpec[] {
  const byId = new Map(d.nodes.map((n) => [n.id, n]))
  const pinBoxes = new Map<Node, PinBox>()
  const pin = (id: string, name: string | null | undefined): PinEnd | null => {
    const n = byId.get(id)
    if (!name || !n || (n.type !== 'part' && n.type !== 'ip')) return null
    let layout = pinBoxes.get(n)
    if (!layout) pinBoxes.set(n, (layout = pinBox(n)))
    const spot = layout.pins.find((p) => p.name === name)
    if (!spot) return null
    const { x, y } = boxOf(n)
    const stub = { l: [-PIN_STUB, 0], r: [PIN_STUB, 0], t: [0, -PIN_STUB], b: [0, PIN_STUB] }[spot.side]
    return { side: spot.side, at: { x: x + spot.x + stub[0]!, y: y + spot.y + stub[1]! } }
  }
  return d.edges.map((e: Edge, i) => ({
    source: e.source,
    target: e.target,
    src_pin: pin(e.source, e.data.sourcePin),
    tgt_pin: pin(e.target, e.data.targetPin),
    curve: styles[i]!.curve,
    label: styles[i]!.label,
    downward: e.type === 'forward',
  }))
}

/** The room a route and its label take. */
function extentOf({ pts, label_at, label_size }: Route): Rect[] {
  const path = Rect.bounds(pts.map((p) => ({ ...p, w: 0, h: 0 })))
  return [...(path ? [path] : []), ...(label_at ? [Rect.around(label_at, label_size.w, label_size.h)] : [])]
}
