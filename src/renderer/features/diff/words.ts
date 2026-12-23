/** Parts of a line, as ranges of its characters. */
export type Ranges = readonly (readonly [from: number, to: number])[]

/** Longer lines (a bundle, a data file) are only told apart by their start and end. */
const MOST_WORDS = 400

const words = (text: string): string[] => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? []

/** What changed between two versions of a line, word by word; null when they have too little in common for that to help. */
export function changedWords(before: string, after: string): [before: Ranges, after: Ranges] | null {
  const [a, b] = [words(before), words(after)]
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const [middleA, middleB] = [a.slice(start, a.length - end), b.slice(start, b.length - end)]
  const kept = middleA.length <= MOST_WORDS && middleB.length <= MOST_WORDS ? common(middleA, middleB) : [new Set<number>(), new Set<number>()] as const
  const isKept = (i: number, length: number, inMiddle: ReadonlySet<number>): boolean => i < start || i >= length - end || inMiddle.has(i - start)
  const same = a.reduce((sum, word, i) => sum + (isKept(i, a.length, kept[0]) && word.trim() ? word.length : 0), 0)
  const longest = Math.max(before.replace(/\s/g, '').length, after.replace(/\s/g, '').length)
  if (longest === 0 || same < longest * 0.3) return null
  return [ranges(a, (i) => isKept(i, a.length, kept[0])), ranges(b, (i) => isKept(i, b.length, kept[1]))]
}

function ranges(list: readonly string[], isKept: (i: number) => boolean): Ranges {
  const found: [number, number][] = []
  let at = 0
  list.forEach((word, i) => {
    const last = found.at(-1)
    if (!isKept(i)) {
      if (last?.[1] === at) last[1] = at + word.length
      else found.push([at, at + word.length])
    }
    at += word.length
  })
  return found
}

/** The places of the words two lists share in the same order, as many as there are. */
function common(a: readonly string[], b: readonly string[]): [ReadonlySet<number>, ReadonlySet<number>] {
  const width = b.length + 1
  const table = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!)
  }
  const [inA, inB] = [new Set<number>(), new Set<number>()]
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      // A blank between two changed words is part of the change: single blanks would tear it to pieces.
      if (a[i]!.trim() || inA.has(i - 1)) {
        inA.add(i)
        inB.add(j)
      }
      i++
      j++
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++
    else j++
  }
  return [inA, inB]
}
