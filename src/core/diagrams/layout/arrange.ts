/** The full layout: frames from the inside out, each as one box of the level around it. */

import { ancestors, parentMap } from '../graph'
import { isInterruptEdge } from '../hw'
import { Kind } from '../kinds'
import { edgeText, labelSize } from '../labels'
import { Diagram, type Edge, type Pos, type Size } from '../model'
import { frameLook, nodeSize } from '../size'
import { fitFrames } from './frames'
import type { Link } from './graph'
import type { Flow } from './layered'
import { arrangeBoxes } from './pack'
import { arrangePattern } from './patterns'
import { fitZoom } from './screen'

/** Where the whole drawing starts. */
const ORIGIN = 40
/** How much better the other direction must fit a screen to be taken instead of the kind's own. */
const BETTER = 1.25
/** The top level, as the frame of the nodes that are in none. */
const ROOT = ''

type Spacing = Omit<Flow, 'horizontal'>
const SPACING: Spacing = { gap: 64, rankGap: 84, wrapBelow: 0.25 }
const MODEL_SPACING: Spacing = { gap: 48, rankGap: 34, wrapBelow: 0 }
const HARDWARE_SPACING: Spacing = { gap: 70, rankGap: 130, wrapBelow: 1 }
/** Long chains in rows, like text. */
const BAND_SPACING: Spacing = { gap: 52, rankGap: 60, wrapBelow: 0.9 }

/** Links that do not say what comes after what: shortcuts of a model; clocks, resets and interrupts of a circuit. */
function ordersBoxes(kind: Kind, e: Edge): boolean {
  if (kind === 'nn-architecture') return e.type !== 'skip' && e.type !== 'attention'
  return !Kind.isHardware(kind) || (e.type !== 'clock' && e.type !== 'reset' && !isInterruptEdge(e))
}

/** One frame (or the whole drawing) with what is directly in it. */
interface Level {
  /** Its type, for the room it keeps around them. */
  type: string
  members: string[]
  links: Link[]
}

/** The members of each frame, and the links between them: a link between two frames' contents links the frames. */
function levels(d: Diagram): Map<string, Level> {
  const kind = Diagram.kind(d)
  const parents = parentMap(d)
  const out = new Map<string, Level>([[ROOT, { type: '', members: [], links: [] }]])
  const place = new Map<string, number>()
  const typeOf = new Map(d.nodes.map((n) => [n.id, n.type]))
  for (const n of d.nodes) {
    if (place.has(n.id)) continue
    const frame = parents.get(n.id) ?? ROOT
    let level = out.get(frame)
    if (!level) out.set(frame, (level = { type: typeOf.get(frame)!, members: [], links: [] }))
    place.set(n.id, level.members.push(n.id) - 1)
  }
  for (const e of d.edges) {
    if (!place.has(e.source) || !place.has(e.target) || !ordersBoxes(kind, e)) continue
    // outermost first: the first place where they part is the level the link belongs to
    const from = [e.source, ...ancestors(parents, e.source)].reverse()
    const to = [e.target, ...ancestors(parents, e.target)].reverse()
    let i = 0
    while (from[i] !== undefined && from[i] === to[i]) i++
    if (from[i] === undefined || to[i] === undefined) continue
    const text = edgeText(e)
    const label = text === null ? null : labelSize(text)
    out.get(from[i - 1] ?? ROOT)!.links.push({
      from: place.get(from[i]!)!,
      to: place.get(to[i]!)!,
      label: label && { w: label.w + 12, h: label.h + 8 },
    })
  }
  return out
}

interface Drawing {
  at: Map<string, Pos>
  size: Size
}

/** Makes a bar as long as the row that hangs on it, so that its lines run straight. */
function stretchBars(levelOf: Map<string, Level>, sizeOf: Map<string, Size>, bars: ReadonlySet<string>, gap: number): void {
  for (const { members, links } of levelOf.values()) {
    members.forEach((id, bar) => {
      if (!bars.has(id)) return
      const rows = [links.filter((l) => l.from === bar).map((l) => l.to), links.filter((l) => l.to === bar).map((l) => l.from)]
      const long = rows.map((row) => [...new Set(row)].reduce((sum, i) => sum + (sizeOf.get(members[i]!)?.w ?? 0) + gap, 0))
      const { w, h } = sizeOf.get(id)!
      sizeOf.set(id, { w: Math.max(w, ...long), h })
    })
  }
}

/** `runsDown`: the frames whose contents do, whatever way the drawing runs. */
function arrange(levelOf: Map<string, Level>, sizeOf: Map<string, Size>, flow: Flow, runsDown: ReadonlySet<string>): Drawing {
  const at = new Map<string, Pos>()
  /** Size of a level's contents; the places of its members are written relative to it. */
  const visit = (frame: string): Size => {
    const { members, links } = levelOf.get(frame)!
    const sizes = members.map((id) => {
      if (!levelOf.has(id)) return sizeOf.get(id)!
      const inner = visit(id)
      const { side, top } = frameLook(levelOf.get(id)!.type)
      return { w: inner.w + 2 * side, h: inner.h + top + side }
    })
    const placed = arrangeBoxes(sizes, links, runsDown.has(frame) ? { ...flow, horizontal: false } : flow)
    members.forEach((id, i) => at.set(id, placed.at[i]!))
    return placed.size
  }
  const size = visit(ROOT)
  const settle = (frame: string, x: number, y: number): void => {
    for (const id of levelOf.get(frame)!.members) {
      const p = at.get(id)!
      p.x += x
      p.y += y
      if (!levelOf.has(id)) continue
      const { side, top } = frameLook(levelOf.get(id)!.type)
      settle(id, p.x + side, p.y + top)
    }
  }
  settle(ROOT, ORIGIN, ORIGIN)
  return { at, size }
}

/** The direction a diagram asks for (`meta.direction`: `LR`, `RL`, `TB`, `TD`, `BT`); null when it leaves it to the layout. */
function askedDirection(d: Diagram): { horizontal: boolean; reversed: boolean } | null {
  const direction = (d.meta as { direction?: unknown } | null | undefined)?.direction
  switch (direction) {
    case 'LR':
    case 'RL':
      return { horizontal: true, reversed: direction === 'RL' }
    case 'TB':
    case 'TD':
    case 'BT':
      return { horizontal: false, reversed: direction === 'BT' }
    default:
      return null
  }
}

/** A copy with every node placed anew and every frame around its members. What is drawn from its data has no places to give. */
export function arrangeAll(d: Diagram): Diagram {
  const out = structuredClone(d)
  const kind = Diagram.kind(d)
  if (Kind.isWhole(kind) || !d.nodes.length) return out
  const layout = Kind.layout(kind)
  if (layout && layout !== 'free') {
    const places = arrangePattern(d, layout)
    const [left, top] = [Math.min(...[...places.values()].map((p) => p.x)), Math.min(...[...places.values()].map((p) => p.y))]
    for (const n of out.nodes) {
      const { x, y, w, h } = places.get(n.id)!
      n.position = { x: Math.round(x - left + ORIGIN), y: Math.round(y - top + ORIGIN) }
      if (w !== undefined && h !== undefined) n.data.size = { w: Math.round(w), h: Math.round(h) }
    }
    return out
  }

  // Instructions stand below each other, so that their cycles do too.
  const rows = d.nodes.filter((n) => n.type === 'instruction')
  const levelOf = levels(rows.length ? { ...d, nodes: d.nodes.filter((n) => n.type !== 'instruction') } : d)
  const sizeOf = new Map(d.nodes.map((n) => [n.id, nodeSize(n)]))
  const asked = askedDirection(d)
  if (asked?.reversed) for (const { links } of levelOf.values()) for (const l of links) [l.from, l.to] = [l.to, l.from]

  const isModel = kind === 'nn-architecture'
  const isHardware = Kind.isHardware(kind)
  const isBanded = Kind.isBanded(kind)
  const spacing = isModel ? MODEL_SPACING : isHardware ? HARDWARE_SPACING : isBanded ? BAND_SPACING : SPACING
  const horizontal = asked?.horizontal ?? Kind.horizontal(kind)
  // A bar lies across what hangs on it.
  const bars = new Set(d.nodes.filter((n) => n.type === 'interconnect' || n.type === 'bus-bar').map((n) => n.id))
  const runsDown = new Set(isBanded && !asked ? [...levelOf].flatMap(([frame, { members }]) => members.some((id) => bars.has(id) || (frame === ROOT && levelOf.has(id))) ? [frame] : []) : [])
  if (runsDown.size) {
    stretchBars(levelOf, sizeOf, bars, spacing.gap)
    for (const n of out.nodes) if (bars.has(n.id)) n.data.size = { ...sizeOf.get(n.id)! }
  }
  let drawing = arrange(levelOf, sizeOf, { ...spacing, horizontal }, runsDown)
  if (!asked && !isModel && !isHardware && !isBanded && Kind.lines(kind) !== 'onward' && fitZoom(drawing.size) * BETTER < 1) {
    const turned = arrange(levelOf, sizeOf, { ...spacing, horizontal: !horizontal }, runsDown)
    if (fitZoom(turned.size) > fitZoom(drawing.size) * BETTER) drawing = turned
  }
  let below = rows.length < d.nodes.length ? ORIGIN + drawing.size.h + 40 : ORIGIN
  for (const n of rows) {
    drawing.at.set(n.id, { x: ORIGIN, y: below })
    below += sizeOf.get(n.id)!.h + 4
  }
  for (const n of out.nodes) n.position = drawing.at.get(n.id)!
  fitFrames(out)
  return out
}
