/** Colours for things of one kind beside each other: the branches of a repository and of a map, bars, slices. */

import { limbsOf, tracksOf } from '../graph'
import type { Edge } from '../model'
import { once, type Drawing } from './options'
import type { Ink } from './types'

/** Always in this order: neighbours in it can be told apart with every kind of colour vision. */
const SERIES: readonly Ink[] = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8']
/** The colour of the i-th thing; those after the eighth are grey, for a ninth colour would look like one of the others. */
export const seriesInk = (i: number): Ink => SERIES[i] ?? 'fg3'

/** The colour a box has from where it belongs. */
export function boxInk(drawing: Drawing, id: string): Ink | null {
  if (drawing.kind === 'gitflow') {
    const { names, of } = once(drawing, tracksOf)
    const track = of.get(id)
    return track === undefined ? null : seriesInk(names.indexOf(track))
  }
  if (drawing.kind !== 'mind-map') return null
  const limb = once(drawing, limbsOf).get(id)
  return limb === undefined ? null : seriesInk(limb)
}

/** The same for a line: that of the box it leads to; a merge comes from its branch. */
export const lineInk = (drawing: Drawing, e: Edge): Ink | null => boxInk(drawing, e.type === 'merges' ? e.source : e.target)
