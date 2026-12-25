/** Gantt charts: a row for each job, in the order of the file, its bar from its start to its end. */

import { Rect } from '../geometry'
import type { Diagram, Node } from '../model'
import { drawHead } from '../scene/edges'
import type { Opts } from '../scene/options'
import { BORDER, box, ink, line, roundedPath, RULE, tint } from '../scene/painter'
import { seriesInk } from '../scene/series'
import type { Scene } from '../scene/types'
import { width } from '../text'
import { Page } from './page'
import { dateTicks, moment, numberTicks } from './scale'

export interface Span {
  from: number
  to: number
}

/** When each job runs: what it says, else after what it waits for; a day long when nobody says how long. */
export function spans(d: Diagram): { of: Map<string, Span>; isDates: boolean } {
  const jobs = d.nodes.filter((n) => n.type !== 'note')
  const isDates = jobs.some((n) => moment(n.data.start)?.isDate || moment(n.data.end)?.isDate)
  const read = (text: string | null | undefined): ReturnType<typeof moment> => {
    const found = moment(text)
    return found && found.isDate === isDates ? found : null
  }
  const known = jobs.flatMap((n) => read(n.data.start)?.at ?? read(n.data.end)?.at ?? [])
  const first = known.length ? Math.min(...known) : 0
  const before = Map.groupBy(d.edges, (e) => e.target)
  const byId = new Map(jobs.map((n) => [n.id, n]))
  const of = new Map<string, Span>()
  const open = new Set<string>()
  const find = (n: Node): Span => {
    const made = of.get(n.id)
    if (made) return made
    open.add(n.id)
    const earlier = (before.get(n.id) ?? []).flatMap((e) => (byId.has(e.source) && !open.has(e.source) ? [find(byId.get(e.source)!).to] : []))
    open.delete(n.id)
    const [start, end] = [read(n.data.start), read(n.data.end)]
    const length = n.type === 'milestone' ? 0 : Math.max(0, n.data.duration ?? 1)
    const last = end && end.at + (n.type === 'milestone' ? 0 : end.span)
    const from = start?.at ?? (last !== null && n.data.duration != null ? last - length : earlier.length ? Math.max(...earlier) : last !== null ? last - length : first)
    const span = { from, to: Math.max(from, last ?? from + length) }
    of.set(n.id, span)
    return span
  }
  for (const n of jobs) find(n)
  return { of, isDates }
}

const ROW = 34
const HEAD = 34

export function buildGantt(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const { paint } = page
  const jobs = d.nodes.filter((n) => n.type !== 'note')
  if (!jobs.length) return page.done()
  const { of, isDates } = spans(d)
  const all = [...of.values()]
  const [from, to] = [Math.min(...all.map((s) => s.from)), Math.max(...all.map((s) => s.to))]
  const length = Math.max(to - from, 1)
  const scale = Math.min(40, Math.max(760 / length, Math.min(6, 1400 / length)))
  const names = Math.min(300, Math.max(150, ...jobs.map((n) => width(n.label, { size: 12 }) + 40)))
  const xOf = (at: number): number => names + 16 + (at - from) * scale
  const w = length * scale
  const sections = [...new Set(jobs.map((n) => n.data.section || ''))]

  // Rows first, so that lines and bars know theirs.
  const rows: { n: Node | null; name: string; y: number }[] = []
  let y = HEAD
  const add = (n: Node | null, name: string): void => {
    rows.push({ n, name, y })
    y += ROW
  }
  for (const section of sections) {
    if (section) add(null, section)
    for (const n of jobs) if ((n.data.section || '') === section) add(n, n.label)
  }
  const right = xOf(to) + 130
  for (const row of rows) if (!row.n) paint.rect(box(0, row.y, right, ROW), 0, tint('sunk', 0.8))
  const ticks = isDates ? dateTicks(from, to, Math.max(2, Math.floor(w / 58))) : numberTicks(from, to, Math.max(2, Math.min(12, Math.floor(w / 58)))).filter((t) => t.at >= from && t.at <= to)
  for (const { at, text } of ticks) {
    paint.line(xOf(at), HEAD, xOf(at), y, RULE)
    paint.text(xOf(at) + 3, 12, 64, text, { size: 10.5, mono: true, ink: 'fg3' })
  }
  paint.line(0, HEAD, right, HEAD, BORDER)
  paint.line(names + 6, 0, names + 6, y, RULE)

  const waits = new Set(d.edges.map((e) => e.source))
  for (const { n, name, y: top } of rows) {
    if (!n) {
      paint.text(10, top + 9, names - 14, name, { size: 12, weight: 'bold' })
      continue
    }
    paint.text(sections[0] || sections.length > 1 ? 22 : 10, top + 9, names - 26, name, { size: 12 })
    const { from: a, to: b } = of.get(n.id)!
    const middle = top + ROW / 2
    const color = seriesInk(sections.indexOf(n.data.section || ''))
    if (n.type === 'milestone') {
      const x = xOf(a)
      paint.polygon([{ x, y: middle - 9 }, { x: x + 9, y: middle }, { x, y: middle + 9 }, { x: x - 9, y: middle }], ink('fg'))
      page.box(n, box(x - 10, middle - 10, 20, 20))
      continue
    }
    const r = page.box(n, box(xOf(a), middle - 9, Math.max(4, (b - a) * scale), 18))
    const progress = n.data.progress
    paint.rect(r, 4, ink('bg'))
    paint.rect(r, 4, progress == null ? ink(color) : tint(color, 0.3))
    if (progress) paint.rect(box(r.x, r.y, r.w * Math.min(1, Math.max(0, progress / 100)), r.h), 4, ink(color))
    const facts = [progress != null && `${progress} %`, n.data.owner].filter(Boolean).join(' · ')
    if (facts) paint.text(Rect.right(r) + (waits.has(n.id) ? 14 : 8), middle - 8, 114, facts, { size: 10.5, ink: 'fg3' })
  }
  for (const e of d.edges) {
    const [a, b] = [page.rect(e.source), page.rect(e.target)]
    if (!a || !b || a === b) continue
    const [start, end] = [{ x: Rect.right(a), y: a.y + a.h / 2 }, { x: b.x, y: b.y + b.h / 2 }]
    const isBelow = end.y > start.y
    const pts = end.x - start.x >= 14
      ? [start, { x: start.x + 6, y: start.y }, { x: start.x + 6, y: end.y }, end]
      : [start, { x: start.x + 6, y: start.y }, { x: start.x + 6, y: end.y + (isBelow ? -ROW / 2 : ROW / 2) }, { x: end.x - 10, y: end.y + (isBelow ? -ROW / 2 : ROW / 2) }, { x: end.x - 10, y: end.y }, end]
    const pen = line(ink('edge'), 1.2)
    paint.path(roundedPath(pts, 4), null, pen)
    drawHead(paint, 'filled', end, { x: 1, y: 0 }, pen)
    page.route(e.id, pts)
  }
  return page.done(box(0, 0, right, y))
}
