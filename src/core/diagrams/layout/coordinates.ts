/** Where the boxes of each rank sit across the flow: near their neighbours, in order, without touching. */

import type { Layered } from './graph'

const PASSES = 10
/** Pieces of a long link pull harder on each other than boxes do, so that it runs straight. */
const STRAIGHT = 4

/** Centre of every box and dummy across the flow. */
export function crossCoordinates(g: Layered, gap: number): Float64Array {
  const { layers, up, down, size, boxes } = g
  const x = new Float64Array(size.length)
  const isDummy = (v: number): boolean => v >= boxes
  const step = (a: number, b: number): number => (size[a]!.cross + size[b]!.cross) / 2 + (isDummy(a) || isDummy(b) ? gap * 0.35 : gap)
  /** Offsets of a layer's boxes when packed. */
  const packed = layers.map((layer) => {
    const at = new Float64Array(layer.length)
    for (let i = 1; i < layer.length; i++) at[i] = at[i - 1]! + step(layer[i - 1]!, layer[i]!)
    return at
  })
  layers.forEach((layer, r) => {
    const middle = (packed[r]!.at(-1) ?? 0) / 2
    layer.forEach((v, i) => (x[v] = packed[r]![i]! - middle))
  })

  const pull = (v: number, neighbours: readonly number[], sum: { x: number; weight: number }): void => {
    for (const u of neighbours) {
      const w = isDummy(u) && isDummy(v) ? STRAIGHT : 1
      sum.x += x[u]! * w
      sum.weight += w
    }
  }
  for (let pass = 0; pass < PASSES; pass++) {
    const downward = pass % 2 === 0
    const both = pass >= PASSES - 2
    for (let i = 0; i < layers.length; i++) {
      const r = downward ? i : layers.length - 1 - i
      const layer = layers[r]!
      const wanted = new Float64Array(layer.length)
      const weight = new Float64Array(layer.length)
      layer.forEach((v, k) => {
        const sum = { x: 0, weight: 0 }
        if (both || downward) pull(v, up[v]!, sum)
        if (both || !downward) pull(v, down[v]!, sum)
        wanted[k] = (sum.weight ? sum.x / sum.weight : x[v]!) - packed[r]![k]!
        weight[k] = sum.weight || 0.5
      })
      const fitted = isotonic(wanted, weight)
      layer.forEach((v, k) => (x[v] = fitted[k]! + packed[r]![k]!))
    }
  }
  return x
}

/** The non-decreasing values closest to `wanted` (weighted least squares, pool adjacent violators). */
export function isotonic(wanted: ArrayLike<number>, weight: ArrayLike<number>): Float64Array {
  const n = wanted.length
  const mean = new Float64Array(n)
  const total = new Float64Array(n)
  const count = new Int32Array(n)
  let top = -1
  for (let i = 0; i < n; i++) {
    top++
    mean[top] = wanted[i]!
    total[top] = weight[i]!
    count[top] = 1
    while (top > 0 && mean[top - 1]! > mean[top]!) {
      const w = total[top - 1]! + total[top]!
      mean[top - 1] = (mean[top - 1]! * total[top - 1]! + mean[top]! * total[top]!) / w
      total[top - 1] = w
      count[top - 1]! += count[top]!
      top--
    }
  }
  const out = new Float64Array(n)
  for (let b = 0, i = 0; b <= top; b++) for (let k = 0; k < count[b]!; k++) out[i++] = mean[b]!
  return out
}
