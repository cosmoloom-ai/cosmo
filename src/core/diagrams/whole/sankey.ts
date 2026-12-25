/** Sankey diagrams: how much flows from stage to stage, as bands as wide as their amount. */

import { ranksOf } from '../graph'
import type { Diagram, Edge, Node } from '../model'
import type { Opts } from '../scene/options'
import { box, ink, tint } from '../scene/painter'
import { seriesInk } from '../scene/series'
import type { Scene } from '../scene/types'
import { Page } from './page'
import { amount } from './scale'

const HIGH = 420
const BAR = 14
const GAP = 22
const COLUMN = 250

/** A flow from one column to the next. */
interface Part {
  value: number
  from: Stage
  to: Stage
}

interface Stage {
  /** None where a flow only passes a column on its way. */
  n: Node | null
  rank: number
  total: number
  y: number
  out: Part[]
  in: Part[]
}

export function buildSankey(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const { paint } = page
  const nodes = d.nodes.filter((n) => n.type !== 'note')
  if (!nodes.length) return page.done()
  const ids = new Set(nodes.map((n) => n.id))
  const flows = d.edges.filter((e) => ids.has(e.source) && ids.has(e.target) && e.source !== e.target)
  const of = (e: Edge): number => Math.max(0, e.data.value ?? 0)
  const sum = (parts: readonly Part[]): number => parts.reduce((total, p) => total + p.value, 0)
  const ranks = ranksOf(d, nodes)
  const stages = new Map(nodes.map((n): [string, Stage] => [n.id, { n, rank: ranks.get(n.id)!, total: 0, y: 0, out: [], in: [] }]))
  const all = [...stages.values()]
  // A flow over several columns has a place of its own in each, so that it passes beside the bars there.
  const ways = new Map(flows.map((e): [Edge, Part[]] => {
    const [first, last] = [stages.get(e.source)!, stages.get(e.target)!]
    const stops = [first, ...Array.from({ length: Math.max(0, last.rank - first.rank - 1) }, (_, i): Stage => ({ n: null, rank: first.rank + 1 + i, total: 0, y: 0, out: [], in: [] })), last]
    all.push(...stops.slice(1, -1))
    return [e, stops.slice(1).map((to, i) => {
      const part = { value: of(e), from: stops[i]!, to }
      part.from.out.push(part)
      to.in.push(part)
      return part
    })]
  }))
  for (const s of all) s.total = Math.max(sum(s.out), sum(s.in))
  const columns = [...Map.groupBy(all, (s) => s.rank)].sort(([a], [b]) => a - b).map(([, column]) => column)
  const most = Math.max(...columns.map((column) => column.reduce((total, s) => total + s.total, 0)))
  const scale = most ? HIGH / most : 0
  const heightOf = (s: Stage): number => Math.max(4, s.total * scale)
  const place = (column: Stage[]): void => {
    const h = column.reduce((total, s) => total + heightOf(s) + GAP, -GAP)
    let y = -h / 2
    for (const s of column) {
      s.y = y
      y += heightOf(s) + GAP
    }
  }
  columns.forEach(place)
  // Every stage near what it is joined to, there and back.
  const middle = (parts: readonly Part[], end: 'from' | 'to', s: Stage): number => {
    const total = sum(parts)
    return total ? parts.reduce((so, p) => so + p.value * (p[end].y + heightOf(p[end]) / 2), 0) / total : s.y + heightOf(s) / 2
  }
  for (let pass = 0; pass < 4; pass++) {
    for (const column of pass % 2 ? columns.toReversed() : columns) {
      const wanted = new Map(column.map((s) => [s, pass % 2 ? middle(s.out, 'to', s) : middle(s.in, 'from', s)]))
      column.sort((a, b) => wanted.get(a)! - wanted.get(b)!)
      place(column)
    }
  }
  const top = Math.min(...all.map((s) => s.y))
  const x = (rank: number): number => rank * COLUMN
  const color = new Map(nodes.map((n, i) => [n.id, seriesInk(i)]))
  const starts = new Map<Part, number>()
  const ends = new Map<Part, number>()
  for (const s of all) {
    for (const [parts, at, end] of [[s.out, starts, 'to'], [s.in, ends, 'from']] as const) {
      let y = s.y - top
      for (const p of parts.toSorted((a, b) => a[end].y - b[end].y)) {
        at.set(p, y)
        y += p.value * scale
      }
    }
  }
  for (const e of flows) {
    const h = Math.max(1.5, of(e) * scale)
    const parts = ways.get(e)!.map((p) => ({ left: x(p.from.rank) + BAR, right: x(p.to.rank), a: starts.get(p)!, b: ends.get(p)! }))
    const there = parts.map(({ left, right, a, b }) => `${left} ${a}C${(left + right) / 2} ${a} ${(left + right) / 2} ${b} ${right} ${b}`)
    const back = parts.toReversed().map(({ left, right, a, b }) => `${right} ${b + h}C${(left + right) / 2} ${b + h} ${(left + right) / 2} ${a + h} ${left} ${a + h}`)
    paint.path(`M${[...there, ...back].join('L')}Z`, tint(color.get(e.source)!, 0.32))
    // Its middle, in short steps.
    page.route(e.id, parts.flatMap(({ left, right, a, b }) => Array.from({ length: 13 }, (_, i) => {
      const at = i / 12
      return { x: left + (right - left) * (1.5 * at * (1 - at) + at ** 3), y: h / 2 + a + (b - a) * at * at * (3 - 2 * at) }
    })))
  }
  const lastRank = Math.max(...columns.map((column) => column[0]!.rank))
  for (const s of all) {
    if (!s.n) continue
    const r = page.box(s.n, box(x(s.rank), s.y - top, BAR, heightOf(s)))
    paint.rect(r, 2, ink(color.get(s.n.id)!))
    // Beside its bar; the last ones at the right, where nothing flows.
    const y = r.y + r.h / 2
    paint.text(r.x + BAR + 8, y - 16, COLUMN - BAR - 24, s.n.label, { size: 12, weight: 'bold' })
    const isUnknown = flows.some((e) => (e.source === s.n!.id || e.target === s.n!.id) && e.data.value == null)
    paint.text(r.x + BAR + 8, y, COLUMN - BAR - 24, isUnknown && !s.total ? '?' : `${amount(s.total)}${isUnknown ? ' + ?' : ''}${s.n.data.value ? ` ${s.n.data.value}` : ''}`, { size: 11, ink: 'fg2' })
  }
  return page.done(box(0, 0, x(lastRank) + BAR + 150, Math.max(...all.map((s) => s.y - top + heightOf(s)))))
}
