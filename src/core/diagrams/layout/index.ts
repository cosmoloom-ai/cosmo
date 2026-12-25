/**
 * Readable drawings without hand-placed boxes. `arrangeAll` places everything; `arrangeForView` is what the editor shows for a file,
 * which keeps the saved places unless they cannot be read.
 */

import { Rect } from '../geometry'
import { ancestors, isContainer, parentMap, type Parents } from '../graph'
import { Diagram, type Node, type Pos, type Size } from '../model'
import { Kind } from '../kinds'
import { frameLook, nodeSize } from '../size'
import { arrangeAll } from './arrange'
import { boxOf, fitFrames, issues } from './frames'
import type { Placed } from './layered'
import { arrangeBoxes } from './pack'

export { arrangeAll } from './arrange'
export { boxOf, fitFrames, issues, type Issues } from './frames'

/** `none`: the file's own places (new nodes added); `frames`: frames fitted around their members; `full`: everything placed anew. */
export type ArrangeMode = 'none' | 'frames' | 'full'

/** Layouts in which a new box cannot stand just anywhere: it is laid out with all the others. */
const GROWN = new Set(['tree', 'mind-map', 'ring', 'branches', 'bonds'])

/** Between the drawing and new nodes beside it, and between a frame's members and new ones. */
const SIDE_GAP = 140
const MEMBER_GAP = 48

/**
 * A copy in which every node has a place: the ones without one are laid out among themselves to the right of the drawing, or in their
 * frame next to what is already there.
 */
export function placeMissing(d: Diagram): Diagram {
  const layout = Kind.layout(Diagram.kind(d)) ?? ''
  if (d.nodes.every((n) => !n.position) || (GROWN.has(layout) && d.nodes.some((n) => !n.position))) return arrangeAll(d)
  const out = structuredClone(d)
  if (d.nodes.every((n) => n.position)) return out

  const parents = parentMap(d)
  const filled = new Set(parents.values())
  const byId = new Map(out.nodes.map((n) => [n.id, n]))
  const placed = out.nodes.filter((n) => n.position)
  // a frame without a place of its own follows its members
  const refit = new Set(out.nodes.filter((n) => isContainer(n) && (!n.position || !n.data.size)).map((n) => n.id))
  const homeOf = (n: Node): string | null => {
    const frame = parents.get(n.id)
    return frame !== undefined && byId.get(frame)!.position ? frame : null
  }
  const added = Map.groupBy(
    out.nodes.filter((n) => !n.position && !filled.has(n.id)),
    homeOf,
  )
  for (const [frame, nodes] of added) {
    const { at, size } = laidOut(d, nodes)
    const corner = frame === null ? besideAll(placed) : besideMembers(byId.get(frame)!, size, placed, parents)
    nodes.forEach((n, i) => (n.position = { x: Math.round(corner.x + at[i]!.x), y: Math.round(corner.y + at[i]!.y) }))
    if (frame !== null) for (const f of [frame, ...ancestors(parents, frame)]) refit.add(f)
  }
  if (refit.size) fitFrames(out, refit)
  return out
}

function besideAll(placed: readonly Node[]): Pos {
  const all = Rect.bounds(placed.map(boxOf))!
  return { x: Rect.right(all) + SIDE_GAP, y: all.y }
}

/** Below a frame's members, or to their right when only there the frame can grow without covering something. */
function besideMembers(frame: Node, size: Size, placed: readonly Node[], parents: Parents): Pos {
  const members = Rect.bounds(placed.filter((n) => parents.get(n.id) === frame.id).map(boxOf))
  const box = boxOf(frame)
  const { side, top } = frameLook(frame.type)
  if (!members) return { x: box.x + side, y: box.y + top }
  const others = placed.filter((n) => n !== frame && !ancestors(parents, n.id).includes(frame.id) && !ancestors(parents, frame.id).includes(n.id)).map(boxOf)
  const spots = [
    { x: members.x, y: Rect.bottom(members) + MEMBER_GAP },
    { x: Rect.right(members) + MEMBER_GAP, y: members.y },
  ]
  const isFree = (at: Pos): boolean => {
    const grown = Rect.union(box, Rect.inflate({ ...at, ...size }, side))
    return !others.some((o) => Rect.intersects(o, grown))
  }
  return spots.find(isFree) ?? spots[0]!
}

function laidOut(d: Diagram, nodes: readonly Node[]): Placed {
  const number = new Map(nodes.map((n, i) => [n.id, i]))
  const links = d.edges.flatMap((e) => {
    const from = number.get(e.source)
    const to = number.get(e.target)
    return from === undefined || to === undefined ? [] : [{ from, to }]
  })
  return arrangeBoxes(nodes.map(nodeSize), links, { horizontal: false, gap: 50, rankGap: 70, wrapBelow: 0 })
}

/** The drawing the editor shows for a file, and how far it is from the file's own places. */
export function arrangeForView(d: Diagram): [Diagram, ArrangeMode] {
  const kind = Diagram.kind(d)
  if (Kind.isWhole(kind)) return [structuredClone(d), 'none']
  const view = placeMissing(d)
  // On a plan a chair stands on the floor and a door in the wall.
  if (Kind.layout(kind) === 'free') return [view, 'none']
  const found = issues(view)
  if (!found.overlaps.length && !found.misfit.length) return [view, 'none']
  if (!found.overlaps.length) {
    fitFrames(view, new Set(found.misfit))
    const left = issues(view)
    if (!left.overlaps.length && !left.misfit.length) return [view, 'frames']
  }
  return [arrangeAll(d), 'full']
}
