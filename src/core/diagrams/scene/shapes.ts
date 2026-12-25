/** Boxes by their form and symbols, as the tables of `shapes` and `symbols` have them. */

import { NAME_LH, quartersOf, sheetOf, symbolBox } from '../contents'
import { BODY, BODY_LH, PAD, TITLE, TITLE_LH } from '../fonts'
import { Rect } from '../geometry'
import type { Node, Pos } from '../model'
import type { Outline } from '../route'
import { corners } from '../route/outline'
import { bodyOf, insetsOf, lookOf, symbolOf, wordsOf, type Form } from '../shapes'
import { placed } from '../symbols'
import { badges, cardBody } from './cards'
import { nodeGlyph } from './glyphs'
import type { Drawing } from './options'
import { BORDER, box, ink, line, lucide, RULE, tint } from './painter'
import { boxInk } from './series'
import type { Ink, Paint, Stroke } from './types'

export const FORM_OUTLINES: Partial<Record<Form, Outline>> = {
  round: 'rect', pill: 'pill', ellipse: 'ellipse', cloud: 'ellipse', hexagon: 'hexagon', parallelogram: 'parallelogram', trapezoid: 'trapezoid', document: 'document', chevron: 'chevron', 'both-ways': 'both-ways', tag: 'tag', triangle: 'triangle',
  cube: 'symbol', drum: 'symbol',
}

/** Fills a shape so that the grid of the canvas does not show through its tint. */
export function tinted(color: Ink | undefined, draw: (fill: Paint, stroke: Stroke | null) => void): void {
  if (!color) return draw(ink('card'), BORDER)
  if (color !== 'accent') draw(ink('card'), null)
  draw(tint(color, 0.1), line(tint(color, 0.6), 1.2))
}

// ---- forms -----------------------------------------------------------------

function cloudPath({ x, y, w, h }: Rect): string {
  const at = (px: number, py: number): string => `${(x + px * w).toFixed(1)} ${(y + py * h).toFixed(1)}`
  return `M${at(0.2, 1)}C${at(0.02, 1)} ${at(-0.02, 0.62)} ${at(0.12, 0.52)}C${at(0.06, 0.24)} ${at(0.26, 0.1)} ${at(0.38, 0.2)}C${at(0.46, -0.04)} ${at(0.74, -0.02)} ${at(0.76, 0.24)}C${at(0.92, 0.2)} ${at(1, 0.4)} ${at(0.92, 0.54)}C${at(1.03, 0.68)} ${at(0.98, 1)} ${at(0.8, 1)}Z`
}

/** A box in its form, with the words of a card. */
export function formBox(drawing: Drawing, n: Node, r: Rect): void {
  const { paint } = drawing
  const look = lookOf(n.type)
  const form = look?.form ?? 'card'
  const color = boxInk(drawing, n.id) ?? look?.ink
  if (form === 'sheet') return sheet(drawing, n, r)
  if (form === 'cube' || form === 'drum') return solid(drawing, n, r, form)
  const { x, y, w, h } = r
  const [right, bottom] = [Rect.right(r), Rect.bottom(r)]
  tinted(color, (fill, stroke) => {
    const points = corners(FORM_OUTLINES[form] ?? 'rect', r)
    if (points) paint.polygon(points, fill, stroke)
    else if (form === 'ellipse') paint.ellipse(r, fill, stroke)
    else if (form === 'cloud') paint.path(cloudPath(r), fill, stroke)
    else if (form === 'document') paint.path(`M${x} ${y}L${right} ${y}L${right} ${bottom - 8}C${right - w * 0.25} ${bottom - 22} ${x + w * 0.25} ${bottom + 8} ${x} ${bottom - 6}Z`, fill, stroke)
    else if (form === 'delay') paint.path(`M${x} ${y}L${right - h / 2} ${y}A${h / 2} ${h / 2} 0 0 1 ${right - h / 2} ${bottom}L${x} ${bottom}Z`, fill, stroke)
    else paint.rect(r, form === 'pill' ? h / 2 : form === 'round' ? Math.min(14, h / 2) : 8, fill, n.type === 'call-activity' ? line(ink('fg'), 2.4) : stroke)
  })
  if (form === 'bars') for (const at of [x + 9, right - 9]) paint.line(at, y, at, bottom, BORDER)
  const { side, top, bottom: under } = insetsOf(form, w)
  cardBody(drawing, n, box(x + side, y + top, w - 2 * side, h - top - under))
  const mark = n.type === 'task' && n.data.marker ? TASK_ICONS[n.data.marker] : null
  if (mark) paint.icon(box(x + 9, y + 9, 14, 14), lucide(mark), ink('fg3'))
}

/** A block or a drum in three dimensions, its icon on top, its words below. */
function solid(drawing: Drawing, n: Node, r: Rect, form: 'cube' | 'drum'): void {
  const { paint } = drawing
  const color = lookOf(n.type)?.ink ?? 'accent'
  const b = bodyOf(r)
  const cx = b.x + b.w / 2
  const [left, right, bottom] = [b.x, Rect.right(b), Rect.bottom(b)]
  const pen = line(tint(color, 0.75), 1.2)
  const faces = (draw: (shade: number, d: string) => void): void => {
    if (form === 'cube') {
      draw(0.32, `M${left} ${b.y + 26}L${cx} ${b.y + 52}L${cx} ${bottom}L${left} ${bottom - 26}Z`)
      draw(0.2, `M${right} ${b.y + 26}L${cx} ${b.y + 52}L${cx} ${bottom}L${right} ${bottom - 26}Z`)
      draw(0.1, `M${cx} ${b.y}L${right} ${b.y + 26}L${cx} ${b.y + 52}L${left} ${b.y + 26}Z`)
    } else {
      draw(0.26, `M${left} ${b.y + 24}L${left} ${bottom - 24}A52 24 0 0 0 ${right} ${bottom - 24}L${right} ${b.y + 24}Z`)
      draw(0.1, `M${left} ${b.y + 24}A52 24 0 0 1 ${right} ${b.y + 24}A52 24 0 0 1 ${left} ${b.y + 24}Z`)
    }
  }
  faces((shade, d) => { paint.path(d, ink('card')); paint.path(d, tint(color, shade), pen) })
  const icon = nodeGlyph(n, drawing.opts) ?? lucide(lookOf(n.type)!.icon)
  paint.icon(box(cx - 12, b.y + (form === 'cube' ? 14 : 12), 24, 24), icon, ink(color))
  cardBody(drawing, wordsOf(n), box(r.x, Rect.bottom(b) - 2, r.w, r.h - b.h))
}

// ---- symbols ---------------------------------------------------------------

const SYMBOL_INKS: Record<string, Ink> = { 'start-event': 'ok', 'end-event': 'danger' }
const EVENT_ICONS: Record<string, string> = { timer: 'clock', message: 'mail', error: 'zap', signal: 'triangle', conditional: 'list-checks', cancel: 'x', terminate: 'circle-stop', link: 'arrow-right', escalation: 'arrow-up', compensation: 'rotate-cw' }
export const TASK_ICONS: Record<string, string> = { user: 'user-round', service: 'cog', script: 'scroll-text', send: 'mail', receive: 'mail', manual: 'hammer', rule: 'table-2' }
/** What an event, a gateway and a task can be. */
export const EVENTS: readonly string[] = Object.keys(EVENT_ICONS)
export const TASKS: readonly string[] = Object.keys(TASK_ICONS)
export const GATEWAYS: readonly string[] = ['exclusive', 'parallel', 'inclusive', 'event']

export function symbolShape(drawing: Drawing, n: Node, r: Rect): void {
  const { paint } = drawing
  const symbol = symbolOf(n.type)!
  const { core, words, value, text } = symbolBox(n)
  const at = { x: r.x + core.x, y: r.y + core.y, w: core.w, h: core.h }
  const turned = quartersOf(n)
  const color = boxInk(drawing, n.id) ?? SYMBOL_INKS[n.type]
  const pen = line(ink(color ?? 'fg'), n.type === 'end-event' ? 3 : 1.5)
  for (const { d, fill, line: edge, width = 1.2 } of symbol.layers ?? []) {
    const path = placed(d, symbol, at, turned)
    // What is behind a tinted surface does not show through it.
    if (fill && edge) paint.path(path, ink('card'))
    paint.path(path, fill ? tint(...fill) : null, edge ? line(ink(edge), width) : null)
  }
  if (symbol.body) {
    const body = placed(symbol.body, symbol, at, turned)
    paint.path(body, ink('card'))
    paint.path(body, color ? tint(color, 0.14) : null, pen)
  }
  if (symbol.lines) paint.path(placed(symbol.lines, symbol, at, turned), null, pen)
  if (symbol.solid) paint.path(placed(symbol.solid, symbol, at, turned), ink(color ?? 'fg'))
  for (const [x, y, text] of symbol.letters ?? []) {
    const [px, py] = placed(`M${x} ${y}`, symbol, at, turned).slice(1).split(' ').map(Number) as [number, number]
    paint.text(px - 24, py - 8, 48, text, { size: 11, weight: 'bold', align: 'center', ink: 'fg2' })
  }
  const c = Rect.center(at)
  if (n.type.endsWith('-event')) {
    const icon = EVENT_ICONS[n.data.marker ?? '']
    if (icon) paint.icon(box(c.x - 8, c.y - 8, 16, 16), lucide(icon), ink(color ?? 'fg'))
  }
  if (n.type === 'gateway') gatewayMark(drawing, n.data.marker ?? 'exclusive', c)
  const next = paint.lines(r.x + text.x, r.y + text.y, text.w, words, NAME_LH, { size: 11.5, weight: 'medium', align: text.align })
  if (value) paint.text(r.x + text.x, next, text.w, value, { size: 10, mono: true, ink: 'fg3', align: text.align })
}

function gatewayMark({ paint }: Drawing, marker: string, { x, y }: Pos): void {
  const pen = line(ink('fg'), 2.4)
  if (marker === 'parallel') {
    paint.line(x - 9, y, x + 9, y, pen)
    paint.line(x, y - 9, x, y + 9, pen)
  } else if (marker === 'inclusive') paint.ellipse(box(x - 8, y - 8, 16, 16), null, pen)
  else if (marker === 'event') {
    paint.ellipse(box(x - 11, y - 11, 22, 22), null, line(ink('fg'), 1.2))
    paint.polygon([0, 1, 2, 3, 4].map((i) => ({ x: x + 6.5 * Math.sin((i * 2 * Math.PI) / 5), y: y - 6.5 * Math.cos((i * 2 * Math.PI) / 5) })), null, line(ink('fg'), 1.2))
  } else {
    paint.line(x - 7, y - 7, x + 7, y + 7, pen)
    paint.line(x + 7, y - 7, x - 7, y + 7, pen)
  }
}

// ---- sheets ----------------------------------------------------------------

export function sheet(drawing: Drawing, n: Node, r: Rect): void {
  const { paint } = drawing
  const { keyword, title, body, rows } = sheetOf(n)
  const color = lookOf(n.type)?.ink
  tinted(color, (fill, stroke) => paint.rect(r, 6, fill, stroke))
  const { x, y, w } = r
  if (keyword) paint.text(x + PAD, y + 7, w - 2 * PAD, keyword, { size: 10, ink: 'fg3', align: 'center' })
  let at = paint.lines(x + PAD, y + (keyword ? 21 : 8), w - 2 * PAD, title, TITLE_LH, { size: TITLE.size, weight: 'bold', align: 'center' }) + 8
  const pen = color ? line(tint(color, 0.35), 1) : RULE
  if (body.length) {
    paint.line(x, at, x + w, at, pen)
    at = paint.lines(x + PAD, at + 5, w - 2 * PAD, body, BODY_LH, { size: BODY.size, ink: 'fg2' }) + 5
  }
  if (rows.length) {
    paint.line(x, at, x + w, at, pen)
    paint.lines(x + PAD, at + 4, w - 2 * PAD, rows, 18, { size: BODY.size, mono: true })
  }
  badges({ paint }, n, r)
}
