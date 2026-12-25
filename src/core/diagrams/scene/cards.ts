/** Boxes with a title, a line that says what they are, and a text: most of the architecture notation. */

import { Rect } from '../geometry'
import type { Node } from '../model'
import { BADGE_H, BODY, BODY_LH, cardHeight, cardText, GLYPH_H, PAD, PERSON_HEAD, SUB, SUB_LH, TITLE, TITLE_LH } from '../size'
import { lookOf } from '../shapes'
import { truncate, width } from '../text'
import { nodeGlyph } from './glyphs'
import { typeName, type Drawing } from './options'
import { BORDER, box, ink, line, lucide, tint } from './painter'
import type { Ink, Paint, Stroke } from './types'

const INTERNAL_KINDS = new Set(['c4-context', 'c4-container', 'c4-component', 'high-level', 'microservice', 'uml-deployment'])
const INTERNAL_TYPES = new Set(['system', 'container', 'component', 'service', 'database', 'queue'])

/** Parts of the system itself are tinted; what is outside it is not. */
function cardPaint({ kind }: Drawing, n: Node): { fill: Paint; border: Stroke } {
  const isInternal = INTERNAL_KINDS.has(kind) && INTERNAL_TYPES.has(n.type)
  return isInternal ? { fill: tint('accent', 0.09), border: line(tint('accent', 0.55), 1) } : { fill: ink('card'), border: BORDER }
}

/** The centred text of a card inside `area`, with its logo above and its badges below; `fromTop` when something else stands below it. */
export function cardBody({ paint, opts }: Drawing, n: Node, area: Rect, fromTop = false): void {
  const text = cardText(n, area.w, typeName(opts.t, n.type))
  const x = area.x + PAD
  const w = area.w - 2 * PAD
  let y = area.y + PAD + (fromTop ? 0 : Math.max(0, (area.h - cardHeight(text)) / 2))
  if (text.glyph) {
    const icon = nodeGlyph(n, opts)
    if (icon) paint.icon(box(area.x + area.w / 2 - 12, y, 24, 24), icon, ink(lookOf(n.type)?.ink ?? 'fg2'))
    y += GLYPH_H
  }
  y = paint.lines(x, y, w, text.title, TITLE_LH, { size: TITLE.size, weight: 'bold', align: 'center' })
  // Its name may say already what it is.
  if (text.sub && text.sub.toLowerCase() !== n.label.trim().toLowerCase()) {
    paint.text(x, y + 1, w, text.sub, { size: SUB.size, mono: true, ink: 'fg3', align: 'center' })
    y += SUB_LH + 2
  }
  if (text.body.length) paint.lines(x, y + 6, w, text.body, BODY_LH, { size: BODY.size, ink: 'fg2', align: 'center' })
  badges({ paint }, n, area)
}

/** Requirements of security, standards and code behind a node, as chips at the bottom of its box. */
export function badges({ paint }: Pick<Drawing, 'paint'>, n: Node, area: Rect): void {
  const { security, standards, code } = n.data
  const y = Rect.bottom(area) - BADGE_H + 2
  let x = area.x + PAD
  const chip = (icon: string, text: string, color: Ink): void => {
    const w = 22 + width(text, { size: 10, bold: true })
    if (x + w > Rect.right(area) - PAD / 2) return
    paint.rect(box(x, y, w, 18), 4, tint(color, 0.12))
    paint.icon(box(x + 4, y + 3, 12, 12), lucide(icon), ink(color))
    paint.text(x + 18, y + 2, w - 20, text, { size: 10, weight: 'medium', ink: color })
    x += w + 4
  }
  if (security?.length) chip('shield-check', String(security.length), 'ok')
  for (const s of (standards ?? []).slice(0, 2)) chip('book-check', truncate(s, { size: 10 }, 90), 'accent')
  if (code?.length) chip('file-code', String(code.length), 'fg3')
}

/** The plain card. */
export function card(drawing: Drawing, n: Node, r: Rect, fromTop = false): void {
  const { fill, border } = cardPaint(drawing, n)
  drawing.paint.rect(r, 8, fill, border)
  cardBody(drawing, n, r, fromTop)
}

/** A card with a small icon in its corner. */
export const cardWithIcon =
  (icon: (n: Node) => string) =>
  (drawing: Drawing, n: Node, r: Rect): void => {
    card(drawing, n, r)
    drawing.paint.icon(box(Rect.right(r) - 22, r.y + 8, 14, 14), lucide(icon(n)), ink('fg3'))
  }

/** A head over a rounded body. */
export function person(drawing: Drawing, n: Node, r: Rect): void {
  const { fill } = cardPaint(drawing, n)
  drawing.paint.ellipse(box(r.x + r.w / 2 - 16, r.y, 32, 32), fill, BORDER)
  const body = box(r.x, r.y + PERSON_HEAD, r.w, r.h - PERSON_HEAD)
  drawing.paint.rect(body, 16, fill, BORDER)
  cardBody(drawing, n, body)
}

/** A cylinder. */
export function database(drawing: Drawing, n: Node, { x, y, w, h }: Rect): void {
  const { fill, border } = cardPaint(drawing, n)
  const { paint } = drawing
  const e = 11
  const [top, bottom, right] = [y + e, y + h - e, x + w]
  const [above, below] = [y - e * 0.35, y + h + e * 0.35]
  paint.path(`M${x} ${top}C${x} ${above} ${right} ${above} ${right} ${top}L${right} ${bottom}C${right} ${below} ${x} ${below} ${x} ${bottom}Z`, fill, border)
  paint.path(`M${x} ${top}C${x} ${y + e * 2.35} ${right} ${y + e * 2.35} ${right} ${top}`, null, border)
  cardBody(drawing, n, box(x, y + 14, w, h - 14))
}

/** A cylinder on its side. */
export function queue(drawing: Drawing, n: Node, { x, y, w, h }: Rect): void {
  const { fill, border } = cardPaint(drawing, n)
  const { paint } = drawing
  const e = 12
  const [left, right, bottom] = [x + e, x + w - e, y + h]
  const [far, near] = [x + w + e * 0.35, x - e * 0.35]
  paint.path(`M${left} ${y}L${right} ${y}C${far} ${y} ${far} ${bottom} ${right} ${bottom}L${left} ${bottom}C${near} ${bottom} ${near} ${y} ${left} ${y}Z`, fill, border)
  const inner = x + w - e * 2.35
  paint.path(`M${right} ${y}C${inner} ${y} ${inner} ${bottom} ${right} ${bottom}`, null, border)
  cardBody(drawing, n, box(x + 10, y, w - 30, h))
}

/** A box in three dimensions. */
export function deploymentNode(drawing: Drawing, n: Node, { x, y, w, h }: Rect): void {
  const { paint } = drawing
  const o = 10
  const [right, bottom] = [x + w, y + h]
  paint.polygon([{ x, y: y + o }, { x: x + o, y }, { x: right, y }, { x: right - o, y: y + o }], ink('sunk'), BORDER)
  paint.polygon([{ x: right - o, y: y + o }, { x: right, y }, { x: right, y: bottom - o }, { x: right - o, y: bottom }], ink('sunk'), BORDER)
  const front = box(x, y + o, w - o, h - o)
  paint.rect(front, 2, ink('card'), BORDER)
  cardBody(drawing, n, front)
}

export function externalSystem(drawing: Drawing, n: Node, r: Rect): void {
  drawing.paint.rect(r, 8, ink('sunk'), BORDER)
  cardBody(drawing, n, r)
}

/** A card with its topics as chips. */
export function broker(drawing: Drawing, n: Node, r: Rect): void {
  card(drawing, n, r, true)
  const topics = n.data.elements ?? []
  const { paint } = drawing
  const left = r.x + PAD
  let x = left
  let y = Rect.bottom(r) - 8 - 22 * Math.ceil(topics.length / 3)
  for (const topic of topics) {
    const w = Math.min(width(topic, { size: 10, mono: true }) + 10, (r.w - 2 * PAD - 8) / 3)
    if (x + w > Rect.right(r) - PAD + 0.5) {
      x = left
      y += 22
    }
    paint.rect(box(x, y, w, 18), 4, null, BORDER)
    paint.text(x + 3, y + 2, w - 6, topic, { size: 10, mono: true, ink: 'fg2', align: 'center' })
    x += w + 4
  }
}

/** A box with pointed sides, one logo and two lines. */
export function gateway({ paint, opts }: Drawing, n: Node, { x, y, w, h }: Rect): void {
  const [right, bottom, middle] = [x + w, y + h, y + h / 2]
  const inset = 20
  paint.polygon(
    [{ x: x + inset, y }, { x: right - inset, y }, { x: right, y: middle }, { x: right - inset, y: bottom }, { x: x + inset, y: bottom }, { x, y: middle }],
    ink('card'),
    BORDER,
  )
  paint.icon(box(x + w / 2 - 7, y + 12, 14, 14), nodeGlyph(n, opts) ?? lucide('waypoints'), ink('fg3'))
  paint.text(x + 26, y + 30, w - 52, n.label, { size: TITLE.size, weight: 'bold', align: 'center' })
  paint.text(x + 26, y + 48, w - 52, n.data.service || n.data.technology || typeName(opts.t, n.type), { size: 10, mono: true, ink: 'fg3', align: 'center' })
}

/** A package: a tab over a box with its contents. */
export function packageBox({ paint, opts }: Drawing, n: Node, { x, y, w, h }: Rect): void {
  const tab = Math.min(90, w * 0.5)
  paint.rect(box(x, y, tab, 20), 4, ink('sunk'), BORDER)
  paint.icon(box(x + 7, y + 4, 12, 12), lucide('folder'), ink('fg3'))
  paint.text(x + 22, y + 3, tab - 26, n.data.stereotype ? `«${n.data.stereotype}»` : typeName(opts.t, 'package'), { size: 10, ink: 'fg3' })
  paint.rect(box(x, y + 19, w, h - 19), 6, ink('card'), BORDER)
  paint.text(x + PAD, y + 27, w - 2 * PAD, n.label, { size: TITLE.size, weight: 'bold' })
  paint.lines(x + PAD, y + 49, w - 2 * PAD, (n.data.elements ?? []).slice(0, 8), 18, { size: 10.5, mono: true, ink: 'fg2' })
}
