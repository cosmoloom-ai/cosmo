/**
 * The drawing of a diagram as a display list in diagram units (see `types`). Nodes without a position are drawn at (0, 0): lay a file out
 * (`layout.arrangeForView`) before drawing it.
 */

import { Rect } from '../geometry'
import { symbolBox, type Terminal } from '../contents'
import { ancestors, isContainer, parentMap } from '../graph'
import { cdcCrossings, PIN_STUB, pinBox, type PinBox } from '../hw'
import { Kind } from '../kinds'
import { boxOf } from '../layout/frames'
import { Diagram, type Edge, type Node, type Pos } from '../model'
import { routeEdges, type EdgeSpec, type PinEnd, type RouteBox } from '../route'
import { bodyOf, isSolid, symbolOf } from '../shapes'
import { meets } from '../route/outline'
import { terminalEnds } from '../terminals'
import { buildWhole } from '../whole'
import { drawEnds, drawLabel, drawLine, edgeStyle, type EdgeStyle } from './edges'
import { drawFrame } from './frames'
import { drawModelCard } from './model_card'
import { drawNode, outline } from './nodes'
import type { Drawing, Opts } from './options'
import { Painter } from './painter'
import { lineInk } from './series'
import type { NodeBox, Part, Route, Scene } from './types'

export type { Opts } from './options'
export * from './types'
export { categoryIcon, nodeGlyph, roleIcon, techLogo } from './glyphs'

/** Pin names and stubs stick out of the boxes of a circuit. */
const PIN_ROOM = PIN_STUB + 14

/** The whole drawing. */
export function build(d: Diagram, opts: Opts): Scene {
  const kind = Diagram.kind(d)
  const whole = buildWhole(d, opts)
  if (whole) return whole
  const drawing: Drawing = { paint: new Painter(), kind, opts, d, known: new Map() }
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
  const styles = d.edges.map((e) => edgeStyle(e, crossings.get(e.id), opts.t, lineInk(drawing, e)))
  const solids = new Map(d.nodes.map((n) => [n.id, routeBox(n, boxFor(n))]))
  const routes = routeEdges(
    [...solids.values()],
    edgeSpecs(d, styles, new Map([...boxes].map(([id, { r }]) => [id, r])), solids),
    opts.fast === true,
  )
  const eachEdge = (what: Part['what'], run: (style: EdgeStyle, r: Route) => void): void => routes.forEach((r, i) => draw(what, d.edges[i]!.id, () => run(styles[i]!, r)))
  const isWired = kind === 'circuit' || Kind.lines(kind) === 'onward'
  const forks = isWired ? forksOf(routes) : new Map<Route, Pos>()
  eachEdge('line', (style, r) => {
    drawLine(paint, style, r, isWired ? 2 : 7)
    const fork = forks.get(r)
    if (fork) paint.ellipse({ x: fork.x - 3, y: fork.y - 3, w: 6, h: 6 }, style.stroke.paint)
  })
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

function routeBox(n: Node, { r, frame }: NodeBox): RouteBox {
  const box: RouteBox = { id: n.id, r, frame, outline: outline(n) }
  if (frame) return box
  if (isSolid(n.type)) return { ...box, core: bodyOf(r) }
  if (n.type === 'medallion') return { ...box, core: { x: r.x + r.w / 2 - 36, y: r.y, w: 72, h: 72 } }
  // Where no letter stands bonds meet in the middle.
  if (n.type === 'atom') return n.label.trim() ? box : { ...box, r: { x: r.x + r.w / 2, y: r.y + r.h / 2, w: 0, h: 0 } }
  const symbol = symbolOf(n.type)
  if (!symbol) return box
  const { x, y, w, h } = symbolBox(n).core
  const { hollow = 0, only } = symbol
  return { ...box, core: { x: r.x + x + hollow, y: r.y + y, w: w - hollow, h }, ...(only && { only }) }
}

/** Where a wire leaves the others that begin at the same place: a dot says that they are one. */
function forksOf(routes: readonly Route[]): Map<Route, Pos> {
  const forks = new Map<Route, Pos>()
  for (const same of Map.groupBy(routes.filter((r) => r.pts.length > 1), ({ pts: [p] }) => `${p!.x} ${p!.y}`).values()) {
    for (const r of same) {
      const [start, turn] = [r.pts[0]!, r.pts[1]!]
      if (r.pts.length < 3) continue
      const far = Math.hypot(turn.x - start.x, turn.y - start.y)
      const goesOn = same.some(({ pts: [, p] }, i) => same[i] !== r && Math.abs(Math.hypot(p!.x - start.x, p!.y - start.y) - Math.hypot(p!.x - turn.x, p!.y - turn.y) - far) < 0.5)
      if (goesOn) forks.set(r, turn)
    }
  }
  return forks
}

function edgeSpecs(d: Diagram, styles: readonly EdgeStyle[], at: ReadonlyMap<string, Rect>, solids: ReadonlyMap<string, RouteBox>): EdgeSpec[] {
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
  const ends = terminalEnds(d, at)
  const spot = (terminal: Terminal | null): PinEnd | null => terminal && { side: terminal.side, at: { x: terminal.x, y: terminal.y } }
  const way = Kind.lines(Diagram.kind(d))
  /** A signal leaves its box at one place, wherever it goes. */
  const out = (id: string): PinEnd | null => {
    const box = way === 'onward' ? solids.get(id) : undefined
    if (!box || box.frame) return null
    const { x, y, w, h } = box.core ?? box.r
    return { side: 'r', at: meets({ x: x + w, y: y + h / 2 }, 'r', box) }
  }
  return d.edges.map((e: Edge, i) => ({
    source: e.source,
    target: e.target,
    src_pin: spot(ends[i]!.source) ?? pin(e.source, e.data.sourcePin) ?? out(e.source),
    tgt_pin: spot(ends[i]!.target) ?? pin(e.target, e.data.targetPin),
    curve: styles[i]!.curve,
    label: styles[i]!.label,
    downward: e.type === 'forward',
    way: e.type === 'assists' ? null : way,
  }))
}

/** The room a route and its label take. */
function extentOf({ pts, label_at, label_size }: Route): Rect[] {
  const path = Rect.bounds(pts.map((p) => ({ ...p, w: 0, h: 0 })))
  return [...(path ? [path] : []), ...(label_at ? [Rect.around(label_at, label_size.w, label_size.h)] : [])]
}
