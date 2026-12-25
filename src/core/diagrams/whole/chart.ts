/** Charts: columns, lines, areas and slices, one node each, their numbers in `data.points` ("Jan 12"). */

import { Rect } from '../geometry'
import type { Diagram, Node, Pos } from '../model'
import type { Opts } from '../scene/options'
import { box, ink, line, tint } from '../scene/painter'
import { seriesInk } from '../scene/series'
import type { Ink, Scene } from '../scene/types'
import { width } from '../text'
import { Page } from './page'
import { amount, numberTicks } from './scale'

export interface Point {
  name: string
  value: number
  unit: string
}

/** "Jan 12", "Week 1: 12.5 ms". */
export function readPoint(text: string): Point | null {
  const found = /^(.*?)\s*[:=]?\s*(?<![\w.])(-?\d[\d,_]*(?:\.\d+)?)\s*([^\d\s][^\d]*)?$/.exec(text.trim())
  return found ? { name: found[1]!.trim(), value: Number(found[2]!.replace(/[,_]/g, '')), unit: found[3]?.trim() ?? '' } : null
}

interface Series {
  node: Node
  color: Ink
  points: Point[]
}

const H = 300
const SMALL = { size: 10.5 }

export function buildChart(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const all = d.nodes.filter((n) => n.type !== 'note').map((node, i): Series => ({ node, color: seriesInk(i), points: (node.data.points ?? []).flatMap((text) => readPoint(text) ?? []) }))
  const slices = all.filter(({ node }) => node.type === 'slice')
  const series = all.filter(({ node }) => node.type !== 'slice')
  const drawn: Rect[] = []
  if (series.length) drawn.push(axes(page, series))
  if (slices.length) drawn.push(ring(page, slices, drawn.length ? Rect.right(drawn[0]!) + 80 : 0))
  return page.done(...drawn)
}

function axes(page: Page, series: Series[]): Rect {
  const { paint } = page
  const names = [...new Set(series.flatMap((s) => s.points.map((p) => p.name)))]
  const values = series.flatMap((s) => s.points.map((p) => p.value))
  const columns = series.filter((s) => s.node.type === 'bars')
  const lines = series.filter((s) => s.node.type !== 'bars')
  const isLow = !columns.length && lines.every((s) => s.node.type === 'line') && Math.min(...values) > 0.6 * Math.max(...values)
  const ticks = numberTicks(isLow ? Math.min(...values) : Math.min(0, ...values), values.length ? Math.max(isLow ? -Infinity : 0, ...values) : 1, 5)
  const [low, high] = [ticks[0]!.at, ticks.at(-1)!.at]
  const yOf = (value: number): number => H - ((value - low) / (high - low)) * H
  const bar = 22
  const slot = Math.max(44, columns.length * (bar + 2) + 22, Math.min(110, Math.max(0, ...names.map((name) => width(name, SMALL))) + 14))
  const w = Math.max(320, names.length * slot)
  const each = w / Math.max(1, names.length)
  const xOf = (i: number): number => (i + 0.5) * each
  const unit = series.flatMap((s) => s.points.map((p) => p.unit)).find(Boolean)

  for (const { at, text } of ticks) {
    paint.line(0, yOf(at), w, yOf(at), line(ink(at === 0 ? 'line_strong' : 'line'), 1))
    paint.text(-60, yOf(at) - 7, 50, text, { ...SMALL, ink: 'fg3', align: 'right' })
  }
  if (unit) paint.text(-60, -28, 90, unit, { ...SMALL, ink: 'fg3' })
  // Every so many names, so that they do not touch.
  const every = Math.ceil((Math.max(0, ...names.map((name) => width(name, SMALL))) + 8) / Math.max(each, 1) - 0.001) || 1
  const thinned = each >= 110 || every < 2 ? 1 : every
  names.forEach((name, i) => i % thinned === 0 && paint.text(xOf(i) - (each * thinned) / 2 + 2, H + 8, each * thinned - 4, name, { ...SMALL, ink: 'fg2', align: 'center' }))

  const isLabelled = series.length === 1 && names.length <= 12
  const value = (x: number, y: number, v: number): void => paint.text(x - 30, y, 60, amount(v), { ...SMALL, ink: 'fg2', align: 'center' })
  const zero = yOf(Math.max(low, 0))
  columns.forEach(({ node, color, points }, k) => {
    const spots: Rect[] = []
    for (const point of points) {
      const x = xOf(names.indexOf(point.name)) + (k - columns.length / 2) * (bar + 2) + 1
      const y = yOf(point.value)
      spots.push(box(x, Math.min(y, zero), bar, Math.abs(zero - y)))
      paint.path(column(x, zero, y, bar), ink(color))
      if (isLabelled) value(x + bar / 2, point.value < 0 ? y + 3 : y - 17, point.value)
    }
    page.box(node, Rect.bounds(spots) ?? box(0, zero - 1, 1, 1))
  })
  for (const { node, color, points } of lines) {
    const pts = points.map((p) => ({ x: xOf(names.indexOf(p.name)), y: yOf(p.value) })).sort((a, b) => a.x - b.x)
    if (node.type === 'area' && pts.length > 1) paint.polygon([{ x: pts[0]!.x, y: zero }, ...pts, { x: pts.at(-1)!.x, y: zero }], tint(color, 0.16))
    if (pts.length > 1) paint.polyline(pts, line(ink(color), 2))
    for (const p of pts) if (pts.length <= 24) paint.ellipse(box(p.x - 4, p.y - 4, 8, 8), ink(color), line(ink('bg'), 2))
    if (isLabelled) {
      points.forEach((p) => {
        const at = { x: xOf(names.indexOf(p.name)), y: yOf(p.value) }
        /** How far the line has climbed, or fallen, where the number ends. */
        const climbs = pts.filter((other) => Math.abs(other.x - at.x) > 0.5 && Math.abs(other.x - at.x) < each * 1.5).map((other) => ((at.y - other.y) / Math.abs(other.x - at.x)) * 14)
        value(at.x, climbs.some((up) => up > 6) && climbs.every((up) => up > -6) ? at.y + 7 : at.y - 20, p.value)
      })
    }
    page.box(node, Rect.bounds(pts.map((p) => box(p.x - 5, p.y - 5, 10, 10))) ?? box(0, zero - 1, 1, 1))
  }
  const top = series.length > 1 ? legend(page, series, w) : -30
  if (series.length === 1) paint.text(0, -50, w, series[0]!.node.label, { size: 12, weight: 'medium' })
  return Rect.bounds([box(-60, Math.min(top, -50), w + 70, 10), box(-60, 0, w + 70, H + 28)])!
}

/** A column with round corners at the end of its value. */
function column(x: number, zero: number, y: number, w: number): string {
  const r = Math.min(4, Math.abs(zero - y))
  const back = y < zero ? r : -r
  return `M${x} ${zero}L${x} ${y + back}Q${x} ${y} ${x + r} ${y}L${x + w - r} ${y}Q${x + w} ${y} ${x + w} ${y + back}L${x + w} ${zero}Z`
}

/** The names of the series in rows above the chart; returns where they begin. */
function legend({ paint }: Page, series: readonly Series[], w: number): number {
  const rows: Series[][] = [[]]
  const wide = ({ node }: Series): number => Math.min(220, width(node.label, { size: 11.5 })) + 36
  let room = w
  for (const one of series) {
    if (wide(one) > room && rows.at(-1)!.length) {
      rows.push([])
      room = w
    }
    rows.at(-1)!.push(one)
    room -= wide(one)
  }
  const top = -34 - rows.length * 20
  rows.forEach((row, i) => {
    let x = 0
    for (const one of row) {
      const y = top + i * 20
      if (one.node.type === 'bars') paint.rect(box(x, y + 3, 12, 12), 3, ink(one.color))
      else paint.line(x, y + 9, x + 14, y + 9, line(ink(one.color), 2.5))
      paint.text(x + 20, y + 1, wide(one) - 34, one.node.label, { size: 11.5, ink: 'fg2' })
      x += wide(one)
    }
  })
  return top
}

const R = 130
const HOLE = 78

/** Parts of a whole as a ring, each with its name, its number and its share beside it. */
function ring(page: Page, slices: Series[], left: number): Rect {
  const { paint } = page
  const parts = slices.map((s) => ({ ...s, value: Math.max(0, readPoint(s.node.data.value ?? '')?.value ?? s.points[0]?.value ?? 0) }))
  const total = parts.reduce((sum, p) => sum + p.value, 0)
  /** Shares already: their sum is a hundred. */
  const isPercent = Math.abs(total - 100) < 0.5
  const rows = Math.max(R * 2, parts.length * 26)
  const c = { x: left + R, y: rows / 2 }
  const at = (angle: number, r: number): Pos => ({ x: c.x + Math.sin(angle) * r, y: c.y - Math.cos(angle) * r })
  const name = Math.min(240, Math.max(...parts.map((p) => width(p.node.label, { size: 12, bold: true }))) + 4)
  const x = c.x + R + 40
  let angle = 0
  parts.forEach(({ node, color, value }, i) => {
    const share = total ? value / total : 0
    const next = angle + share * 2 * Math.PI
    if (share > 0.9999) {
      paint.ellipse(box(c.x - (R + HOLE) / 2, c.y - (R + HOLE) / 2, R + HOLE, R + HOLE), null, line(ink(color), R - HOLE))
    } else if (share > 0) {
      const large = share > 0.5 ? 1 : 0
      const [a, b, e, f] = [at(angle, R), at(next, R), at(next, HOLE), at(angle, HOLE)]
      paint.path(`M${a.x} ${a.y}A${R} ${R} 0 ${large} 1 ${b.x} ${b.y}L${e.x} ${e.y}A${HOLE} ${HOLE} 0 ${large} 0 ${f.x} ${f.y}Z`, ink(color), line(ink('bg'), 2))
    }
    angle = next
    const y = c.y - (parts.length * 26) / 2 + i * 26
    paint.rect(box(x, y + 6, 12, 12), 3, ink(color))
    paint.text(x + 20, y + 4, name, node.label, { size: 12, weight: 'medium' })
    paint.text(x + 24 + name, y + 4, 130, node.data.value == null && !value ? '?' : isPercent ? `${node.data.value}`.replace(/\s*%?$/, ' %') : `${node.data.value ?? amount(value)}${total ? ` · ${Math.round(share * 100)} %` : ''}`, { size: 12, ink: 'fg2' })
    page.box(node, box(x - 6, y, name + 164, 25))
  })
  return box(left, c.y - rows / 2, R * 2 + 40 + name + 160, rows)
}
