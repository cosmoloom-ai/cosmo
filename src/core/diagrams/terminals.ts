/** Where lines meet the terminals of a symbol: the one an edge names, or the one that suits it. */

import { symbolBox, turnedPins, type Terminal } from './contents'
import type { Rect } from './geometry'
import type { Diagram, Node } from './model'
import { symbolOf } from './shapes'

/** The names a line can lead to. */
export const terminalNames = (n: Node): string[] => Object.keys(symbolOf(n.type)?.pins ?? {})

/** The terminals of a box whose corner is at `r`. */
export function terminals(n: Node, r: Rect): Terminal[] {
  if (!terminalNames(n).length) return []
  const { core } = symbolBox(n)
  return turnedPins(n).map((pin) => ({ ...pin, x: r.x + core.x + pin.x, y: r.y + core.y + pin.y }))
}

/** What an edge of a type is for: the terminals it goes to first. */
const MEANT: Readonly<Record<string, readonly string[]>> = { clock: ['CLK'], control: ['sel', 'op', 'EN', 'S'] }

export interface Ends {
  source: Terminal | null
  target: Terminal | null
}

/** Both ends of every edge that meet a terminal. An edge that names none gets a free one: in a circuit the nearest, else out at the right and in at the left. */
export function terminalEnds(d: Diagram, boxes: ReadonlyMap<string, Rect>): Ends[] {
  const ends = d.edges.map((): Ends => ({ source: null, target: null }))
  const met = Map.groupBy(
    d.edges.flatMap((edge, i) => [{ edge, i, end: 'source' as const, id: edge.source, other: edge.target }, { edge, i, end: 'target' as const, id: edge.target, other: edge.source }]),
    ({ id }) => id,
  )
  for (const n of d.nodes) {
    const all = met.get(n.id)
    const r = boxes.get(n.id)
    const spots = r && all ? terminals(n, r) : []
    if (!spots.length) continue
    const used = new Set<Terminal>()
    const open = all!.filter(({ edge, i, end }) => {
      const name = edge.data[`${end}Pin`]
      const spot = spots.find((one) => one.name === name)
      if (spot) used.add((ends[i]![end] = spot))
      return !spot
    })
    const take = (choice: readonly Terminal[], { i, end }: { i: number; end: 'source' | 'target' }): void => void used.add((ends[i]![end] = choice[0]!))
    for (const one of open) {
      const { edge, end, other } = one
      const free = spots.filter((spot) => !used.has(spot))
      if (d.kind === 'circuit') {
        const b = boxes.get(other)
        const far = (spot: Terminal): number => (b ? Math.hypot(b.x + b.w / 2 - spot.x, b.y + b.h / 2 - spot.y) : 0)
        take((free.length ? free : spots).toSorted((a, c) => far(a) - far(c)), one)
        continue
      }
      const meant = end === 'target' ? spots.filter((spot) => MEANT[edge.type]?.includes(spot.name)) : []
      const side = spots.filter((spot) => spot.side === (end === 'source' ? 'r' : 'l'))
      const choice = [...meant, ...side.filter((spot) => free.includes(spot)), ...side]
      if (choice.length) take(choice, one)
    }
  }
  return ends
}
