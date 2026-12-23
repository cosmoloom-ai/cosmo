/** The separate pieces of a drawing next to each other. */

import type { Pos, Size } from '../model'
import type { Link } from './graph'
import { layered, type Flow, type Placed } from './layered'
import { screenWidth } from './screen'

/** Lays out boxes and their links: each connected piece in layers, the pieces side by side in the shape of a screen. */
export function arrangeBoxes(sizes: readonly Size[], links: readonly Link[], flow: Flow): Placed {
  const pieces = connected(sizes.length, links)
  const local = new Int32Array(sizes.length)
  const pieceOf = new Int32Array(sizes.length)
  pieces.forEach((members, p) =>
    members.forEach((v, i) => {
      local[v] = i
      pieceOf[v] = p
    }),
  )
  const inside: Link[][] = pieces.map(() => [])
  for (const l of links) inside[pieceOf[l.from]!]!.push({ from: local[l.from]!, to: local[l.to]!, label: l.label })
  const placed = pieces.map((members, p) => layered(members.map((v) => sizes[v]!), inside[p]!, flow))

  const { corners, size } = shelves(placed.map((p) => p.size), flow.gap)
  const at: Pos[] = sizes.map((_, v) => {
    const p = placed[pieceOf[v]!]!.at[local[v]!]!
    const corner = corners[pieceOf[v]!]!
    return { x: p.x + corner.x, y: p.y + corner.y }
  })
  return { at, size }
}

/** Boxes by connected piece: the largest first, then in file order. */
function connected(n: number, links: readonly Link[]): number[][] {
  const root = Array.from({ length: n }, (_, v) => v)
  const find = (v: number): number => {
    while (root[v] !== v) v = root[v] = root[root[v]!]!
    return v
  }
  for (const { from, to } of links) root[find(from)] = find(to)
  const pieces = new Map<number, number[]>()
  for (let v = 0; v < n; v++) {
    const r = find(v)
    const members = pieces.get(r)
    if (members) members.push(v)
    else pieces.set(r, [v])
  }
  return [...pieces.values()].sort((a, b) => b.length - a.length)
}

/** Corners of the pieces in shelves about a screen wide; small ones are stacked beside a tall one. */
function shelves(sizes: readonly Size[], gap: number): { corners: Pos[]; size: Size } {
  const area = sizes.reduce((sum, s) => sum + (s.w + gap) * (s.h + gap), 0)
  const width = Math.max(...sizes.map((s) => s.w), screenWidth(area))
  const shelf = { y: 0, h: 0 }
  const column = { x: 0, y: 0, w: 0 }
  const all: Size = { w: 0, h: 0 }
  const corners = sizes.map((s) => {
    if (column.w && (column.y + s.h > shelf.y + shelf.h || column.x + s.w > width)) {
      column.x += column.w + gap
      column.y = shelf.y
      column.w = 0
      if (column.x + s.w > width) {
        shelf.y += shelf.h + gap
        shelf.h = 0
        column.x = 0
        column.y = shelf.y
      }
    }
    const corner = { x: column.x, y: column.y }
    column.y += s.h + gap
    column.w = Math.max(column.w, s.w)
    shelf.h = Math.max(shelf.h, s.h)
    all.w = Math.max(all.w, corner.x + s.w)
    all.h = Math.max(all.h, corner.y + s.h)
    return corner
  })
  return { corners, size: all }
}
