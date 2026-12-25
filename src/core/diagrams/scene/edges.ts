/** Edges: their strokes, arrow heads, labels and multiplicities. */

import { readCardinality, type Cardinality } from '../cardinality'
import type { Side } from '../geometry'
import { busInk, domainInk, type Crossing } from '../hw'
import { DASHED_EDGES } from '../kinds'
import { edgeText, LABEL_LINE_H, labelLines } from '../labels'
import type { Edge, Pos } from '../model'
import { endDirection } from '../route'
import { width } from '../text'
import type { Opts } from './options'
import { box, curvePath, dashed, ink, line, roundedPath, type Painter } from './painter'
import type { Ink, Route, Stroke } from './types'

export type Head =
  | 'none'
  | 'open'
  | 'filled'
  | 'triangle'
  | 'triangle_filled'
  | 'diamond'
  | 'diamond_filled'
  /** A small open circle: where a message begins. */
  | 'circle'
  // ends of a relationship
  | Cardinality

export interface EdgeStyle {
  stroke: Stroke
  start: Head
  end: Head
  label: string | null
  /** Multiplicities written at the ends. */
  src_card: string | null
  tgt_card: string | null
  curve: 'l' | 'r' | null
  /** Lines beside each other: a double bond. */
  strands?: 2 | 3
  /** Widening towards its end, as one piece or in bars. */
  wedge?: 'solid' | 'bars'
}

/** Says a crow's foot the same without text? */
const isPlainCardinality = (c: string): boolean => /^\s*(1|0\.\.1|1\.\.1|\*|[01]\.\.[*n]|[nm])\s*$/i.test(c)

const HEADS: Record<string, Head> = {
  inheritance: 'triangle',
  implementation: 'triangle',
  request: 'filled',
  forward: 'filled',
  dataflow: 'filled',
  association: 'none',
  aggregation: 'none',
  composition: 'none',
  line: 'none',
}

/** Types that differ in more than their heads: how wide the line is, its colour and what it ends with. */
const LINES: Record<string, { width?: number; ink?: Ink; end?: Head; start?: Head; dash?: readonly [number, number] }> = {
  follows: { width: 2.4 }, merges: { width: 2.4 },
  threatens: { ink: 'danger', end: 'filled', width: 1.5 }, mitigates: { ink: 'ok', width: 1.5 },
  link: { width: 1.6 }, wireless: { ink: 'accent', dash: [2, 4], width: 1.8 }, tunnel: { ink: 'violet', dash: [8, 4], width: 2 },
  tcp: { width: 1.6, end: 'filled' }, udp: { width: 1.6, end: 'filled' }, serial: { ink: 'orange', width: 1.6, end: 'filled' },
  joins: { width: 1.6 }, extension: { end: 'triangle_filled' }, call: { end: 'filled' }, reply: { end: 'open' },
  'sequence-flow': { end: 'filled' }, 'message-flow': { start: 'circle', end: 'triangle' },
  push: { width: 4, dash: [9, 5], end: 'filled' }, pull: { width: 1.8, end: 'filled' }, pipe: { width: 2.4, end: 'filled' }, 'instrument-line': { width: 1.2 },
  bus: { width: 3.4 }, data: { width: 1.6, end: 'filled' }, control: { ink: 'warn', end: 'filled' }, power: { ink: 'danger', width: 2, end: 'filled' }, forwarding: { ink: 'orange', width: 1.6, end: 'filled' },
  wire: { width: 1.5 }, after: { end: 'filled' }, branch: { width: 1.5 }, assists: { width: 1.3 },
}
/** Lines without a direction. */
const PLAIN_ENDS = new Set(['follows', 'merges', 'link', 'wireless', 'tunnel', 'joins', 'instrument-line', 'bus', 'wire', 'branch', 'assists'])
/** How many lines a bond has. */
const STRANDS: Record<string, 2 | 3> = { 'double-bond': 2, 'triple-bond': 3 }

const netWidth = (bus: string | null | undefined): number => (bus === 'power' ? 2.6 : bus == null || bus === 'GPIO' || bus === 'other' ? 1.3 : 1.7)
const NET_DASH: Record<string, [number, number]> = { 'SWD/JTAG': [5, 3], clock: [5, 3], RF: [2, 3] }

export function edgeStyle(e: Edge, crossing: Crossing | undefined, t: Opts['t'], color: Ink | null = null): EdgeStyle {
  const d = e.data
  const style: EdgeStyle = { stroke: line(ink('edge'), 1.3), start: 'none', end: 'none', label: edgeText(e), src_card: null, tgt_card: null, curve: null }
  switch (e.type) {
    case 'net':
      return { ...style, stroke: { paint: ink(busInk(d.bus, d.net)), width: netWidth(d.bus), dash: NET_DASH[d.bus ?? ''] ?? null } }
    case 'clock':
      return { ...style, stroke: dashed(ink(domainInk(d.clockDomain ?? d.net)), 1.5, 6, 3), end: 'filled' }
    case 'reset':
      return { ...style, stroke: dashed(ink('danger'), 1.2, 2, 3) }
    case 'signal': {
      if (crossing) {
        const cdc = crossing.sync ? `CDC · ${crossing.sync}` : t('diagrams.cdc_unsynced')
        const label = style.label ? `${style.label} · ${cdc}` : cdc
        return { ...style, stroke: line(ink(crossing.sync ? 'ok' : 'danger'), 2.1), end: 'filled', label }
      }
      const isBus = (typeof d.width === 'number' && d.width >= 32) || (d.iface != null && d.iface !== 'native')
      return { ...style, stroke: line(ink('edge'), isBus ? 2 : 1.3), end: 'filled' }
    }
    case 'skip':
      return { ...style, stroke: dashed(ink('blue'), 1.5, 6, 4), end: 'open', curve: 'r' }
    case 'attention':
      return { ...style, stroke: dashed(ink('orange'), 1.5, 2, 4), end: 'open', curve: 'l' }
    case 'relationship': {
      const written = (c: string | null | undefined): string | null => (c && !isPlainCardinality(c) ? c : null)
      return {
        ...style,
        start: readCardinality(d.sourceCardinality),
        end: readCardinality(d.targetCardinality),
        src_card: written(d.sourceCardinality),
        tgt_card: written(d.targetCardinality),
      }
    }
    case 'cable':
      return { ...style, stroke: line(ink('blue'), 2), curve: 'r' }
    case 'single-bond':
    case 'double-bond':
    case 'triple-bond':
      return { ...style, stroke: line(ink('fg'), 1.6), ...(STRANDS[e.type] && { strands: STRANDS[e.type] }) }
    case 'wedge-bond':
    case 'hashed-bond':
      return { ...style, stroke: line(ink('fg'), 1.6), wedge: e.type === 'wedge-bond' ? 'solid' : 'bars' }
    default: {
      const asynchronous = e.type === 'publish' || e.type === 'subscribe'
      const strong = e.type === 'request' || e.type === 'dataflow'
      const own = Object.hasOwn(LINES, e.type) ? LINES[e.type]! : null
      return {
        ...style,
        stroke: { paint: ink(color ?? own?.ink ?? (asynchronous ? 'warn' : 'edge')), width: own?.width ?? (strong ? 1.6 : 1.3), dash: own?.dash ?? (DASHED_EDGES.has(e.type) ? [5, 4] : null) },
        start: e.type === 'composition' ? 'diamond_filled' : e.type === 'aggregation' ? 'diamond' : (own?.start ?? 'none'),
        end: own?.end ?? HEADS[e.type] ?? (PLAIN_ENDS.has(e.type) ? 'none' : 'open'),
        src_card: d.sourceCardinality || null,
        tgt_card: d.targetCardinality || null,
      }
    }
  }
}

/** How far a line stops before its end, so that it does not show through the head. */
const HEAD_LENGTH: Partial<Record<Head, number>> = { triangle: 12, triangle_filled: 12, circle: 8, diamond: 15, diamond_filled: 15, filled: 8 }

/** The line of an edge, its corners as round as `radius`. */
export function drawLine(paint: Painter, style: EdgeStyle, { pts, curve }: Route, radius: number): void {
  if (pts.length < 2) return
  const shortened = pts.slice()
  const shorten = (i: number, by: number, atTarget: boolean): void => {
    const d = endDirection(pts, atTarget)
    const p = pts[i]!
    const next = pts[atTarget ? i - 1 : i + 1]!
    const room = Math.min(by, Math.hypot(next.x - p.x, next.y - p.y))
    shortened[i] = { x: p.x - d.x * room, y: p.y - d.y * room }
  }
  shorten(0, HEAD_LENGTH[style.start] ?? 0, false)
  shorten(pts.length - 1, HEAD_LENGTH[style.end] ?? 0, true)
  if (style.wedge) return drawWedge(paint, style, pts[0]!, pts.at(-1)!)
  const way = curve ? curvePath(shortened) : roundedPath(shortened, radius)
  if (!style.strands) return paint.path(way, null, style.stroke)
  const [a, b] = [pts[0]!, pts.at(-1)!]
  const far = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
  const by = { x: -(b.y - a.y) / far, y: (b.x - a.x) / far }
  for (const off of style.strands === 2 ? [-2.4, 2.4] : [-4.2, 0, 4.2]) paint.line(a.x + by.x * off, a.y + by.y * off, b.x + by.x * off, b.y + by.y * off, style.stroke)
}

/** A bond towards the reader, or away. */
function drawWedge(paint: Painter, { wedge, stroke }: EdgeStyle, a: Pos, b: Pos): void {
  const far = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
  const by = { x: (-(b.y - a.y) / far) * 5, y: ((b.x - a.x) / far) * 5 }
  if (wedge === 'solid') return paint.polygon([a, { x: b.x + by.x, y: b.y + by.y }, { x: b.x - by.x, y: b.y - by.y }], stroke.paint)
  const bars = Math.max(4, Math.round(far / 6))
  for (let i = 1; i <= bars; i++) {
    const t = i / bars
    const c = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
    paint.line(c.x + by.x * t, c.y + by.y * t, c.x - by.x * t, c.y - by.y * t, stroke)
  }
}

/** The mark at the end of an edge: `tip` on the box, `dir` (unit vector) into it. */
export function drawHead(paint: Painter, head: Head, tip: Pos, dir: Pos, stroke: Stroke): void {
  const color = stroke.paint
  const back = (along: number, side: number): Pos => ({ x: tip.x - dir.x * along - dir.y * side, y: tip.y - dir.y * along + dir.x * side })
  const bar = (along: number, side: number, along2: number, side2: number): void => paint.polyline([back(along, side), back(along2, side2)], line(color, 1.3))
  switch (head) {
    case 'none':
      return
    case 'open':
      paint.polyline([back(10, 5), tip, back(10, -5)], line(color, Math.max(1.3, Math.min(stroke.width, 1.8))))
      return
    case 'filled':
      paint.polygon([tip, back(10, 4.5), back(10, -4.5)], color, line(color, 1))
      return
    case 'triangle':
    case 'triangle_filled':
      paint.polygon([tip, back(13, 7), back(13, -7)], head === 'triangle' ? ink('bg') : color, line(color, 1.4))
      return
    case 'circle': {
      const c = back(4, 0)
      paint.ellipse(box(c.x - 4, c.y - 4, 8, 8), ink('bg'), line(color, 1.3))
      return
    }
    case 'diamond':
    case 'diamond_filled':
      paint.polygon([tip, back(8, 5), back(16, 0), back(8, -5)], head === 'diamond' ? ink('bg') : color, line(color, 1.4))
      return
  }
  // the mark next to the box says "at most", the one further out "at least"
  if (head === 'one_many' || head === 'zero_many') {
    bar(0, 7, 12, 0)
    bar(0, -7, 12, 0)
  } else {
    bar(6, 6, 6, -6)
  }
  if (head === 'one' || head === 'one_many') {
    bar(14, 6, 14, -6)
  } else {
    const c = back(19, 0)
    paint.ellipse(box(c.x - 4, c.y - 4, 8, 8), ink('bg'), line(color, 1.3))
  }
}

/** How much of the line a head takes. */
function headRoom(head: Head): number {
  switch (head) {
    case 'none':
      return 0
    case 'open':
    case 'filled':
      return 10
    case 'triangle':
    case 'triangle_filled':
      return 15
    default:
      return 24
  }
}

/** Line height of a multiplicity, and its distance from the line and the box. */
const CARD_H = 13
const CARD_GAP = 4

/** Heads, and the multiplicities just outside the boxes. */
export function drawEnds(paint: Painter, style: EdgeStyle, { pts, src_side, tgt_side }: Route): void {
  if (pts.length < 2) return
  const [first, last] = [pts[0]!, pts.at(-1)!]
  drawHead(paint, style.end, last, endDirection(pts, true), style.stroke)
  drawHead(paint, style.start, first, endDirection(pts, false), style.stroke)
  const card = (text: string | null, p: Pos, side: Side | null, head: Head): void => {
    if (!text) return
    const w = width(text, { size: 10, mono: true })
    const sideways = side === 'l' || side === 'r'
    // beside the line, and clear of the head
    const away = sideways ? CARD_GAP + headRoom(head) : CARD_GAP + (head === 'none' ? 1 : 5)
    const x = side === 'l' ? p.x - away - w : p.x + away
    const y = sideways || side === 't' ? p.y - CARD_GAP - CARD_H : p.y + CARD_GAP
    paint.text(x, y, w, text, { size: 10, mono: true, ink: 'fg2' })
  }
  card(style.src_card, first, src_side, style.start)
  card(style.tgt_card, last, tgt_side, style.end)
}

/** The chip of a label, which hides the lines below it. */
export function drawLabel(paint: Painter, style: EdgeStyle, { label, label_at: at, label_size: { w, h } }: Route): void {
  if (!label || !at) return
  const x = at.x - w / 2
  const y = at.y - h / 2
  const line = style.stroke.paint.ink
  const color: Ink = line === 'danger' || line === 'ok' ? line : 'fg2'
  paint.rect(box(x, y, w, h), 4, ink('bg'))
  paint.lines(x, y + 1, w, labelLines(label), LABEL_LINE_H, { size: 11, weight: 'medium', align: 'center', ink: color })
}
