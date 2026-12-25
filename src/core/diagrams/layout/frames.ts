/** Boxes and frames as placed: where they are, frames around their members, and what overlaps. */

import { RectIndex, Rect } from '../geometry'
import { ancestors, isContainer, parentMap } from '../graph'
import type { Diagram, Node } from '../model'
import { frameLook, nodeSize } from '../size'

/** The box of a node; one without a position is at (0, 0). */
export function boxOf(n: Node): Rect {
  const { w, h } = nodeSize(n)
  return { x: n.position?.x ?? 0, y: n.position?.y ?? 0, w, h }
}

/** Fits frames (those in `only`, or all) around their members, inner ones first. */
export function fitFrames(d: Diagram, only: ReadonlySet<string> | null = null): void {
  const parents = parentMap(d)
  const members = new Map<string, Node[]>()
  for (const n of d.nodes) {
    const frame = parents.get(n.id)
    if (frame === undefined) continue
    const list = members.get(frame)
    if (list) list.push(n)
    else members.set(frame, [n])
  }
  const frames = d.nodes.filter((n) => isContainer(n) && (!only || only.has(n.id)))
  const depth = new Map(frames.map((f) => [f, ancestors(parents, f.id).length]))
  for (const f of frames.sort((a, b) => depth.get(b)! - depth.get(a)!)) {
    const around = Rect.bounds((members.get(f.id) ?? []).filter((m) => m.position).map(boxOf))
    if (!around) {
      f.position ??= { x: 0, y: 0 }
      continue
    }
    const { side, top } = frameLook(f.type)
    const x = Math.round(around.x - side)
    const y = Math.round(around.y - top)
    f.position = { x, y }
    f.data.size = { w: Math.round(Rect.right(around) + side) - x, h: Math.round(Rect.bottom(around) + side) - y }
  }
}

/** Boxes may cover each other this much before the drawing counts as unreadable. */
const TOLERANCE = 12
/** How far a member may stick out of its frame. */
const SLACK = 4

const overlapping = (a: Rect, b: Rect): boolean =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > TOLERANCE && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > TOLERANCE

const inside = (inner: Rect, outer: Rect): boolean =>
  inner.x >= outer.x - SLACK &&
  inner.y >= outer.y - SLACK &&
  Rect.right(inner) <= Rect.right(outer) + SLACK &&
  Rect.bottom(inner) <= Rect.bottom(outer) + SLACK

export interface Issues {
  /** Pairs of boxes (or a box and a frame it is not in) that cover each other. */
  overlaps: [string, string][]
  /** Frames that do not hold their members. */
  misfit: string[]
}

/** What makes the drawing hard to read. */
export function issues(d: Diagram): Issues {
  const parents = parentMap(d)
  const placed = d.nodes.filter((n) => n.position)
  const boxes = placed.map(boxOf)
  const boxById = new Map(placed.map((n, i) => [n.id, boxes[i]!]))
  const around = placed.map((n) => new Set(ancestors(parents, n.id)))
  const index = new RectIndex(boxes)
  const overlaps: [string, string][] = []
  const misfit = new Set<string>()
  placed.forEach((n, i) => {
    const box = boxes[i]!
    index.near(box, (other, k) => {
      const m = placed[k]!
      if (k > i && !around[i]!.has(m.id) && !around[k]!.has(n.id) && overlapping(box, other)) overlaps.push([n.id, m.id])
    })
    const frame = boxById.get(parents.get(n.id) ?? '')
    if (frame && !inside(box, frame)) misfit.add(parents.get(n.id)!)
  })
  return { overlaps, misfit: [...misfit] }
}
