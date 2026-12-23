/** Telling whether two short texts mean the same thing. */

import { ascii } from '../util/ascii'

const FILLER = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'its', 'are', 'all', 'any', 'each', 'system', 'shall', 'should', 'must', 'will', 'can', 'able'])

export interface Wording {
  /** All words, without case, accents and marks. */
  text: string
  /** Those that carry meaning. */
  words: Set<string>
}

export function wording(text: string): Wording {
  const all = ascii(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return { text: all.join(' '), words: new Set(all.filter((w) => /\p{N}/u.test(w) || (w.length > 2 && !FILLER.has(w)))) }
}

/** Texts this alike say the same thing. */
const SAME = 0.8

/** How much two texts share: 1 when they are equal, 0 with no word in common. */
export function likeness(a: Wording, b: Wording): number {
  if (a.text === b.text) return 1
  let shared = 0
  for (const word of a.words) if (b.words.has(word)) shared++
  return shared && shared / Math.max(a.words.size, b.words.size)
}

/** The item most like `to`, when it says the same. */
export function closest<T extends { wording: Wording }>(items: Iterable<T>, to: Wording): T | null {
  let best: T | null = null
  let score = 0
  for (const item of items) {
    const s = likeness(item.wording, to)
    if (s >= SAME && s > score) [best, score] = [item, s]
  }
  return best
}
