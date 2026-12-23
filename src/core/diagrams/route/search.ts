/** The cheapest way from one end to another on the free lines: short, with few turns. */

import { isSideways } from '../geometry'
import type { Pos } from '../model'
import type { FreeLines, Line } from './lines'
import type { End } from './types'

/** What a turn costs, in units of length. */
const TURN = 28
/** Steps after which a way counts as not found. */
const LIMIT = 20_000

/** On `line` at `at`, having come from `from`. */
interface Step {
  line: Line
  at: number
  cost: number
  /** Cost up to here and the least the rest can cost. */
  total: number
  from: Step | null
}

let searches = 0

/** The points of the way, or null when there is none. */
export function findPath(lines: FreeLines, start: End, end: End): Pos[] | null {
  const search = ++searches
  const first = lines.ray(start)
  const last = lines.ray(end)
  const startTip = first.sideways ? start.at.x : start.at.y
  const endTip = last.sideways ? end.at.x : end.at.y
  /** The place on the last line nearest to the end: every way passes it. */
  const gate = Math.abs(last.from - endTip) < Math.abs(last.to - endTip) ? last.from : last.to
  const rest = Math.abs(gate - endTip)
  const goal = last.sideways ? { x: gate, y: last.at } : { x: last.at, y: gate }

  const facing = isSideways(start.side) === isSideways(end.side) && start.side !== end.side
  if (facing && first.sideways === last.sideways && Math.abs(first.at - last.at) < 0.5 && first.from <= last.to && last.from <= first.to) return [start.at, end.at]

  const heap = new Heap()
  heap.push({ line: first, at: startTip, cost: 0, total: 0, from: null })
  /** Cost of the best way known so far. */
  let best = Infinity
  for (let steps = 0; steps < LIMIT; steps++) {
    const step = heap.pop()
    if (!step) return null
    const { line } = step
    if (line === last) return trace(step, start.at, end.at)
    if (line.sideways !== last.sideways && crosses(line, last)) {
      const cost = step.cost + Math.abs(last.at - step.at) + TURN + Math.abs(line.at - endTip)
      if (cost < best) {
        best = cost
        heap.push({ line: last, at: line.at, cost, total: cost, from: step })
      }
    }
    for (const next of lines.crossing(line)) {
      const cost = step.cost + Math.abs(next.at - step.at) + TURN
      // a line that crosses the last one needs one more turn, one beside it two, any other three
      const turns = next.sideways === last.sideways ? 2 : crosses(next, last) ? 1 : 3
      const [x, y] = next.sideways ? [line.at, next.at] : [next.at, line.at]
      const total = cost + Math.abs(x - goal.x) + Math.abs(y - goal.y) + turns * TURN + rest
      if (total < best && visit(next, line.at, cost, search)) heap.push({ line: next, at: line.at, cost, total, from: step })
    }
  }
  return null
}

const crosses = (a: Line, b: Line): boolean => a.from <= b.at && b.at <= a.to && b.from <= a.at && a.at <= b.to

/** Records a place on a line; false when the search was there before, or beside it, at no more cost. */
function visit(line: Line, at: number, cost: number, search: number): boolean {
  const { visits } = line
  if (visits.search !== search) {
    visits.search = search
    visits.at.length = 0
    visits.cost.length = 0
  }
  for (let i = 0; i < visits.at.length; i++) if (visits.cost[i]! + Math.abs(visits.at[i]! - at) <= cost) return false
  visits.at.push(at)
  visits.cost.push(cost)
  return true
}

function trace(last: Step, start: Pos, end: Pos): Pos[] {
  const pts = [end]
  // each step entered its line where the line before it runs
  for (let s: Step = last; s.from; s = s.from) pts.push(s.line.sideways ? { x: s.at, y: s.line.at } : { x: s.line.at, y: s.at })
  pts.push(start)
  return pts.reverse()
}

/** Steps by total cost; of equal ones the furthest along first. */
class Heap {
  private readonly items: Step[] = []

  push(step: Step): void {
    const { items } = this
    let i = items.push(step) - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (!before(step, items[parent]!)) break
      items[i] = items[parent]!
      i = parent
    }
    items[i] = step
  }

  pop(): Step | undefined {
    const { items } = this
    const top = items[0]
    const last = items.pop()
    if (!items.length || !last) return top
    let i = 0
    for (;;) {
      let child = 2 * i + 1
      if (child >= items.length) break
      if (child + 1 < items.length && before(items[child + 1]!, items[child]!)) child++
      if (!before(items[child]!, last)) break
      items[i] = items[child]!
      i = child
    }
    items[i] = last
    return top
  }
}

const before = (a: Step, b: Step): boolean => a.total < b.total || (a.total === b.total && a.cost > b.cost)
