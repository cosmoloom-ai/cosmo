/** The order of the boxes on each rank: as few crossings as a few sweeps find. */

import type { Layered } from './graph'

const SWEEPS = 24
/** Sweeps without a better order before giving up. */
const PATIENCE = 6
/** Pairs of links looked at to swap two boxes; hubs beyond that are ordered by the sweeps alone. */
const SWAP_PAIRS = 4096

/** Reorders `g.layers` so that the links between the ranks cross as little as possible. */
export function orderLayers(g: Layered): void {
  const { layers, up, down } = g
  const pos = new Float64Array(g.size.length)
  const setPositions = (layer: number[]): void => layer.forEach((v, i) => (pos[v] = i))
  layers.forEach(setPositions)

  let best = layers.map((l) => l.slice())
  let fewest = countCrossings(layers, down, pos)
  const key = new Float64Array(g.size.length)
  for (let sweep = 0, stale = 0; sweep < SWEEPS && stale < PATIENCE && fewest > 0; sweep++) {
    const downward = sweep % 2 === 0
    const neighbours = downward ? up : down
    for (let i = 1; i < layers.length; i++) {
      const r = downward ? i : layers.length - 1 - i
      const layer = layers[r]!
      // a box without neighbours on that side keeps its place
      const scale = layers[downward ? r - 1 : r + 1]!.length / layer.length
      for (const v of layer) key[v] = neighbours[v]!.length ? mean(neighbours[v]!, pos) : pos[v]! * scale
      layer.sort((a, b) => key[a]! - key[b]! || pos[a]! - pos[b]!)
      setPositions(layer)
    }
    swapNeighbours(g, pos)
    const crossings = countCrossings(layers, down, pos)
    if (crossings < fewest) {
      fewest = crossings
      best = layers.map((l) => l.slice())
      stale = 0
    } else {
      stale++
    }
  }
  g.layers = best
}

function mean(ids: readonly number[], pos: Float64Array): number {
  let sum = 0
  for (const id of ids) sum += pos[id]!
  return sum / ids.length
}

/** Swaps neighbours on a rank wherever that removes a crossing. */
function swapNeighbours({ layers, up, down }: Layered, pos: Float64Array): void {
  for (let round = 0, changed = true; changed && round < 4; round++) {
    changed = false
    for (const layer of layers) {
      for (let i = 0; i + 1 < layer.length; i++) {
        const a = layer[i]!
        const b = layer[i + 1]!
        if (saved(up[a]!, up[b]!, pos) + saved(down[a]!, down[b]!, pos) <= 0) continue
        layer[i] = b
        layer[i + 1] = a
        pos[b] = i
        pos[a] = i + 1
        changed = true
      }
    }
  }
}

/** Crossings between the links of `a` (left) and `b` (right) that go away when they change places. */
function saved(a: readonly number[], b: readonly number[], pos: Float64Array): number {
  if (a.length * b.length > SWAP_PAIRS) return 0
  let n = 0
  for (const x of a) for (const y of b) n += Math.sign(pos[x]! - pos[y]!)
  return n
}

/** All crossings, each gap in O(links · log boxes) with a Fenwick tree over the lower rank. */
function countCrossings(layers: readonly number[][], down: readonly number[][], pos: Float64Array): number {
  let total = 0
  for (let r = 0; r + 1 < layers.length; r++) {
    const width = layers[r + 1]!.length
    const tree = new Int32Array(width + 1)
    let links = 0
    for (const v of layers[r]!) {
      // links already seen that end further right
      for (const w of down[v]!) {
        let left = 0
        for (let i = pos[w]! + 1; i > 0; i -= i & -i) left += tree[i]!
        total += links - left
      }
      for (const w of down[v]!) for (let i = pos[w]! + 1; i <= width; i += i & -i) tree[i]!++
      links += down[v]!.length
    }
  }
  return total
}
