import type { ChangeSpec, Text } from '@codemirror/state'

/** Beyond this many different lines a text is replaced in one piece: finding out what stayed takes longer than it helps. */
const MOST_EDITS = 400

/** The changes that make `next` of a text, line by line, so the cursor, folded lines and marks outside of them stay where they are. */
export function changesTo(before: Text, next: string): ChangeSpec[] {
  const a = before.toString().split('\n')
  const b = next.split('\n')
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  if (head === a.length && head === b.length) return []
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const [midA, midB] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)]
  const kept = common(midA, midB) ?? []

  const changes: ChangeSpec[] = []
  let [atA, atB] = [0, 0]
  for (const [toA, toB] of [...kept, [midA.length, midB.length] as const]) {
    if (toA > atA || toB > atB) changes.push(replaced(before, head + atA, head + toA, midB.slice(atB, toB)))
    ;[atA, atB] = [toA + 1, toB + 1]
  }
  return changes
}

/** Lines `from` up to `to` (from 0) become `lines`. A line is taken out with the line end before it when it has none after. */
function replaced(text: Text, from: number, to: number, lines: string[]): ChangeSpec {
  if (to < text.lines) return { from: text.line(from + 1).from, to: text.line(to + 1).from, insert: lines.map((line) => `${line}\n`).join('') }
  if (from === text.lines) return { from: text.length, insert: lines.map((line) => `\n${line}`).join('') }
  const start = text.line(from + 1).from
  return lines.length || from === 0 ? { from: start, to: text.length, insert: lines.join('\n') } : { from: start - 1, to: text.length }
}

/** The pairs of lines both have in common, in order; null when they differ too much. */
function common(a: readonly string[], b: readonly string[]): [number, number][] | null {
  const most = Math.min(MOST_EDITS, a.length + b.length)
  let reach = new Map<number, number>([[1, 0]])
  const steps: Map<number, number>[] = []
  for (let edits = 0; edits <= most; edits++) {
    steps.push(reach)
    const next = new Map<number, number>()
    for (let k = -edits; k <= edits; k += 2) {
      const down = k === -edits || (k !== edits && reach.get(k - 1)! < reach.get(k + 1)!)
      let x = down ? reach.get(k + 1)! : reach.get(k - 1)! + 1
      while (x < a.length && x - k < b.length && x - k >= 0 && a[x] === b[x - k]) x++
      next.set(k, x)
      if (x >= a.length && x - k >= b.length) return walkBack(steps, a.length, b.length)
    }
    reach = next
  }
  return null
}

function walkBack(steps: readonly Map<number, number>[], x: number, y: number): [number, number][] {
  const pairs: [number, number][] = []
  for (let edits = steps.length - 1; edits >= 0; edits--) {
    const reach = steps[edits]!
    const k = x - y
    const down = k === -edits || (k !== edits && reach.get(k - 1)! < reach.get(k + 1)!)
    const fromX = edits === 0 ? 0 : reach.get(down ? k + 1 : k - 1)!
    const fromY = edits === 0 ? 0 : fromX - (down ? k + 1 : k - 1)
    while (x > fromX && y > fromY) pairs.push([--x, --y])
    ;[x, y] = [fromX, fromY]
  }
  return pairs.reverse()
}
