/** Timelines and roadmaps: what happens above the line of time, what lasts in bars below it. */

import { Rect } from '../geometry'
import type { Diagram, Node } from '../model'
import type { Opts } from '../scene/options'
import { BORDER, box, ink, line, RULE, tint } from '../scene/painter'
import { seriesInk } from '../scene/series'
import type { Scene } from '../scene/types'
import { width, wrap } from '../text'
import { Page } from './page'
import { dateTicks, moment, numberTicks } from './scale'

const CARD_W = 180
const TITLE = { size: 12.5, bold: true }
const BODY = { size: 11 }

interface Placed {
  n: Node
  x: number
  end: number
}

export function buildTimeline(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const { paint } = page
  const all = d.nodes.filter((n) => n.type !== 'note')
  if (!all.length) return page.done()
  const times = all.map((n) => ({ n, start: moment(n.data.start ?? n.data.end), end: moment(n.data.end) }))
  const isKnown = times.every((t) => t.start) && new Set(times.map((t) => t.start!.isDate)).size === 1
  let axis: { from: number; to: number; isDate: boolean } | null = null
  let placed: Placed[]
  let w = Math.max(820, all.length * 130)
  if (isKnown) {
    const isDate = times[0]!.start!.isDate
    const endOf = (t: (typeof times)[number]): number => (t.end && t.end.isDate === isDate ? t.end.at + t.end.span : t.n.type === 'period' ? t.start!.at + Math.max(t.start!.span, t.n.data.duration ?? 0) : t.start!.at)
    const from = Math.min(...times.map((t) => t.start!.at))
    const to = Math.max(from + 1, ...times.map(endOf))
    axis = { from, to, isDate }
    const xOf = (at: number): number => ((at - from) / (to - from)) * w
    placed = times.map((t) => ({ n: t.n, x: xOf(t.start!.at), end: xOf(endOf(t)) }))
  } else {
    // Nobody said when: in the order of the file, one step after the other.
    w = Math.max(400, all.length * 200)
    placed = all.map((n, i) => ({ n, x: (i + 0.5) * 200, end: (i + 1) * 200 }))
  }

  // Above: cards in as many rows as they need, those that come first nearest to the line.
  const rows: number[] = []
  const events = placed.filter(({ n }) => n.type !== 'period').sort((a, b) => a.x - b.x)
  const cards = events.map(({ n, x }) => {
    const title = wrap(n.label, TITLE, CARD_W - 20, 2)
    const body = n.description ? wrap(n.description, BODY, CARD_W - 20, 3) : []
    const left = Math.min(Math.max(x - CARD_W / 2, -40), w + 40 - CARD_W)
    let row = rows.findIndex((end) => end + 12 <= left)
    if (row < 0) row = rows.length
    rows[row] = left + CARD_W
    const time = n.data.start ?? n.data.end ?? ''
    return { n, x, left, row, title, body, time, h: 14 + (time ? 14 : 0) + title.length * 16 + (body.length ? 4 + body.length * 14 : 0) }
  })
  const heights = rows.map((_, row) => Math.max(...cards.filter((c) => c.row === row).map((c) => c.h)))
  const bottomOf = (row: number): number => -30 - heights.slice(0, row).reduce((sum, h) => sum + h + 14, 0)
  for (const c of cards) paint.line(c.x, bottomOf(c.row), c.x, 0, line(ink('fg4'), 1))
  for (const { n, x, left, row, title, body, time, h } of cards) {
    const isMilestone = n.type === 'milestone'
    const r = page.box(n, box(left, bottomOf(row) - h, CARD_W, h))
    paint.rect(r, 8, ink('card'))
    paint.rect(r, 8, isMilestone ? tint('accent', 0.1) : null, isMilestone ? line(ink('accent'), 1.4) : BORDER)
    let y = r.y + 7
    if (time) paint.text(left + 10, y, CARD_W - 20, time, { size: 10, mono: true, ink: isMilestone ? 'accent_text' : 'fg3' })
    y = paint.lines(left + 10, y + (time ? 14 : 0), CARD_W - 20, title, 16, { size: TITLE.size, weight: 'bold' })
    paint.lines(left + 10, y + 3, CARD_W - 20, body, 14, { size: BODY.size, ink: 'fg2' })
    if (isMilestone) paint.polygon([{ x, y: -8 }, { x: x + 8, y: 0 }, { x, y: 8 }, { x: x - 8, y: 0 }], ink('accent'), line(ink('bg'), 1.5))
  }

  paint.line(-20, 0, w + 20, 0, line(ink('fg2'), 2))
  for (const { n, x } of events) if (n.type !== 'milestone') paint.ellipse(box(x - 5, -5, 10, 10), ink('card'), line(ink('fg2'), 2))
  let y = 14
  if (axis) {
    const { from, to } = axis
    const ticks = axis.isDate ? dateTicks(from, to, 14) : numberTicks(from, to, 8).filter((t) => t.at >= from && t.at <= to)
    for (const { at, text } of ticks) {
      const x = ((at - from) / (to - from)) * w
      paint.line(x, 2, x, 9, line(ink('fg3'), 1))
      paint.text(x - 36, 11, 72, text, { size: 10.5, mono: true, ink: 'fg3', align: 'center' })
    }
    y = 38
  }

  // Below: bars, a group for each section, those that overlap one below the other.
  const periods = placed.filter(({ n }) => n.type === 'period')
  const sections = [...new Set(periods.map(({ n }) => n.data.section || ''))]
  const side = Math.min(170, Math.max(0, ...sections.map((s) => width(s, { size: 11.5, bold: true })))) + 34
  sections.forEach((section, k) => {
    const ends: number[] = []
    const members = periods.filter(({ n }) => (n.data.section || '') === section).sort((a, b) => a.x - b.x)
    const spots = members.map((p) => {
      let row = ends.findIndex((end) => end + 4 <= p.x)
      if (row < 0) row = ends.length
      ends[row] = Math.max(p.end, p.x + 6)
      return { ...p, row }
    })
    if (section) {
      paint.line(-side, y - 4, w + 20, y - 4, RULE)
      paint.text(-side, y + 6, side - 24, section, { size: 11.5, weight: 'bold', ink: 'fg2' })
    }
    for (const { n, x, end, row } of spots) {
      const color = seriesInk(sections.length > 1 ? k : periods.findIndex((p) => p.n === n))
      const r = page.box(n, box(x, y + row * 32, Math.max(6, end - x - 2), 26))
      paint.rect(r, 5, ink('bg'))
      paint.rect(r, 5, tint(color, 0.22), line(ink(color), 1.2))
      const isInside = width(n.label, { size: 11.5, bold: true }) + 16 <= r.w || spots.some((other) => other.row === row && other.x > x)
      paint.text(isInside ? r.x + 8 : Rect.right(r) + 6, r.y + 5, isInside ? r.w - 12 : 240, n.label, { size: 11.5, weight: 'medium' })
    }
    y += ends.length * 32 + 8
  })
  return page.done(box(sections.some(Boolean) ? -side : -40, bottomOf(rows.length), w + 80 + (sections.some(Boolean) ? side - 40 : 0), y - bottomOf(rows.length)))
}
