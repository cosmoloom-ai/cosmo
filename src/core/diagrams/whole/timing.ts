/** UML timing diagrams: a lifeline in each band, its states below each other, its changes along one time. */

import type { Diagram, Node } from '../model'
import { drawHead } from '../scene/edges'
import type { Opts } from '../scene/options'
import { BORDER, box, ink, line, RULE } from '../scene/painter'
import { seriesInk } from '../scene/series'
import type { Scene } from '../scene/types'
import { width } from '../text'
import { Page } from './page'
import { numberTicks } from './scale'

interface Change {
  at: number
  state: string
}

/** "0 Idle", "4.5: Busy". */
export function readChange(text: string): Change | null {
  const found = /^\s*(-?\d+(?:\.\d+)?)\s*[:=]?\s*(.+?)\s*$/.exec(text)
  return found ? { at: Number(found[1]), state: found[2]! } : null
}

interface Lifeline {
  n: Node
  changes: Change[]
  states: string[]
}

const W = 760
const STEP = 26

export function buildTiming(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const { paint } = page
  const lifelines = d.nodes.filter((n) => n.type !== 'note').map((n): Lifeline => {
    const changes = (n.data.points ?? []).flatMap((text) => readChange(text) ?? []).sort((a, b) => a.at - b.at)
    return { n, changes, states: [...new Set([...(n.data.values ?? []), ...changes.map((c) => c.state)])] }
  })
  if (!lifelines.length) return page.done()
  const times = [...lifelines.flatMap((l) => l.changes.map((c) => c.at)), ...d.edges.flatMap((e) => e.data.value ?? [])]
  const last = Math.max(1, ...times)
  const ticks = numberTicks(Math.min(0, ...times), last * 1.08, 10)
  const [from, to] = [ticks[0]!.at, ticks.at(-1)!.at]
  const names = Math.min(190, Math.max(80, ...lifelines.map((l) => width(l.n.label, { size: 12.5, bold: true }) + 24)))
  const labels = Math.min(150, Math.max(40, ...lifelines.flatMap((l) => l.states.map((s) => width(s, { size: 11 }) + 16))))
  const left = names + labels
  const xOf = (at: number): number => left + ((at - from) / (to - from)) * W
  let y = 0
  const yOf = new Map<string, (state: string) => number>()
  const heights = lifelines.map((l) => Math.max(1, l.states.length) * STEP + 24)
  const bottom = heights.reduce((sum, h) => sum + h, 0)
  for (const { at } of ticks) paint.line(xOf(at), 0, xOf(at), bottom, RULE)
  lifelines.forEach(({ n, changes, states }, i) => {
    const h = heights[i]!
    const top = y
    const spot = (state: string): number => top + 12 + (Math.max(0, states.indexOf(state)) + 0.5) * STEP
    yOf.set(n.id, spot)
    paint.rect(box(0, y, left + W, h), 0, null, BORDER)
    paint.line(names, y, names, y + h, BORDER)
    paint.line(left, y, left, y + h, RULE)
    paint.text(12, y + h / 2 - 9, names - 20, n.label, { size: 12.5, weight: 'bold' })
    for (const state of states) paint.text(names + 6, spot(state) - 8, labels - 12, state, { size: 11, ink: 'fg2', align: 'right' })
    const pts = changes.flatMap((c, k) => [...(k ? [{ x: xOf(c.at), y: spot(changes[k - 1]!.state) }] : []), { x: xOf(c.at), y: spot(c.state) }])
    if (pts.length) paint.polyline([...pts, { x: left + W, y: pts.at(-1)!.y }], line(ink(seriesInk(i)), 2.2))
    page.box(n, box(0, y, left, h))
    y += h
  })
  for (const { at, text } of ticks) paint.text(xOf(at) - 30, bottom + 6, 60, text, { size: 10.5, mono: true, ink: 'fg3', align: 'center' })

  /** The state a lifeline has at a time, before what happens then or after it. */
  const stateAt = (id: string, at: number, isAfter: boolean): number | null => {
    const l = lifelines.find((one) => one.n.id === id)
    const state = l?.changes.findLast((c) => (isAfter ? c.at <= at : c.at < at))?.state ?? l?.changes[0]?.state
    return state === undefined ? null : yOf.get(id)!(state)
  }
  for (const e of d.edges) {
    const at = e.data.value
    if (at == null) continue
    const [a, b] = [stateAt(e.source, at, true), stateAt(e.target, at, true)]
    if (a === null || b === null || a === b) continue
    const x = xOf(at)
    const pen = line(ink('edge'), 1.4)
    paint.line(x, a, x, b, pen)
    drawHead(paint, 'filled', { x, y: b }, { x: 0, y: Math.sign(b - a) }, pen)
    page.route(e.id, [{ x, y: a }, { x, y: b }])
    if (!e.label) continue
    const w = width(e.label, { size: 11, bold: true })
    const middle = a < b ? a + 14 : a - 28
    paint.rect(box(x + 5, middle, w + 6, 16), 3, ink('bg'))
    paint.text(x + 8, middle + 1, w + 1, e.label, { size: 11, weight: 'medium', ink: 'fg2' })
  }
  return page.done(box(0, 0, left + W, bottom + 24))
}
