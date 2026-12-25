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
  /** For a line that is broad itself. */
  | 'broad'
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
  /** A flash on the line. */
  bolt?: true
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
  bus: { width: 3.4 }, data: { width: 1.6, end: 'filled' }, control: { ink: 'warn', end: 'filled' }, power: { ink: 'danger', width: 2, end: 'filled' }, forwarding: { ink: 'orange', width: 1.6, end: 'filled' },
  wire: { width: 1.5 }, branch: { width: 1.5 },
  radio: { ink: 'warn', width: 1.2 }, 'satellite-link': { ink: 'blue', width: 1.5, start: 'filled', end: 'filled', dash: [7, 4] }, rf: { width: 1.8, end: 'filled' }, probe: { ink: 'orange', width: 4, end: 'broad' },
}
/** Lines without a direction. */
const PLAIN_ENDS = new Set(['follows', 'merges', 'link', 'wireless', 'tunnel', 'joins', 'bus', 'wire', 'branch', 'radio'])

const netWidth = (bus: string | null | undefined): number => (bus === 'power' ? 2.6 : bus == null || bus === 'GPIO' || bus === 'other' ? 1.3 : 1.7)
const NET_DASH: Record<string, [number, number]> = { 'SWD/JTAG': [5, 3], clock: [5, 3], RF: [2, 3] }

/** `isBench`: instruments listen and answer on a bus. */
export function edgeStyle(e: Edge, crossing: Crossing | undefined, t: Opts['t'], color: Ink | null = null, isBench = false): EdgeStyle {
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
        ...(e.type === 'radio' && { bolt: true }),
        ...(e.type === 'bus' && isBench && { start: 'broad', end: 'broad' }),
      }
    }
  }
}

/** How far a line stops before its end, so that it does not show through the head. */
const HEAD_LENGTH: Partial<Record<Head, number>> = { triangle: 12, triangle_filled: 12, circle: 8, diamond: 15, diamond_filled: 15, filled: 8, broad: 13 }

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
  paint.path(curve ? curvePath(shortened) : roundedPath(shortened, radius), null, style.stroke)
}

/** Half a flash, from its middle to its tip; the other half is the same, turned. Along the line and across it. */
const FLASH = [[0.04, 0.1], [0.5, 0], [-0.14, 0.9], [-0.04, 0.1]] as const
const FLASH_L = 76

/** A flash on the longest piece of a line that its label leaves free. */
export function drawBolt(paint: Painter, { pts, curve, label_at: label, label_size: size }: Route): void {
  const path = curve ? [pts[0]!, pts.at(-1)!] : pts
  let best = { from: 0, to: 0, a: { x: 0, y: 0 }, u: { x: 1, y: 0 } }
  path.slice(1).forEach((b, i) => {
    const a = path[i]!
    const far = Math.hypot(b.x - a.x, b.y - a.y)
    if (!far) return
    const u = { x: (b.x - a.x) / far, y: (b.y - a.y) / far }
    const pieces = [[0, far]]
    if (label) {
      const [dx, dy] = [label.x - a.x, label.y - a.y]
      const [at, aside] = [dx * u.x + dy * u.y, Math.abs(dy * u.x - dx * u.y)]
      const half = Math.min(size.w / 2 / Math.abs(u.x), size.h / 2 / Math.abs(u.y))
      if (aside < (size.w * Math.abs(u.y) + size.h * Math.abs(u.x)) / 2) pieces.splice(0, 1, [0, at - half], [at + half, far])
    }
    for (const [from, to] of pieces as [number, number][]) if (to - from > best.to - best.from) best = { from, to, a, u }
  })
  const { from, to, a, u } = best
  const length = Math.min(FLASH_L, to - from - 4)
  if (length < 14) return
  const middle = (from + to) / 2
  const at = (along: number, across: number): Pos => ({ x: a.x + u.x * (middle + along) - u.y * across, y: a.y + u.y * (middle + along) + u.x * across })
  const broad = Math.max(4, length * 0.12)
  paint.polygon([1, -1].flatMap((side) => FLASH.map(([along, across]) => at(side * along * length, side * across * broad))), ink('s4'), line(ink('warn'), 1))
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
    case 'broad':
      paint.polygon([tip, back(15, 8), back(15, -8)], color)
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
    case 'broad':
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
