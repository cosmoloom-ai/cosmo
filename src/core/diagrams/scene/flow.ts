/** Shapes of flows, behaviour and free drawings. */

import { Rect } from '../geometry'
import type { Node } from '../model'
import { BODY, BODY_LH, noteText, TITLE, TITLE_LH } from '../size'
import { wrap } from '../text'
import type { Drawing } from './options'
import { BORDER, box, ink, line, lucide, RULE, tint } from './painter'

const FG = ink('fg')

export function initial({ paint }: Drawing, _: Node, r: Rect): void {
  paint.ellipse(r, FG)
}

export function final({ paint }: Drawing, _: Node, r: Rect): void {
  paint.ellipse(r, ink('bg'), line(FG, 2))
  paint.ellipse(Rect.inflate(r, -6), FG)
}

export function bar({ paint }: Drawing, _: Node, r: Rect): void {
  paint.rect(r, 3, FG)
}

/** A diamond; a decision has its question inside. */
export function diamond({ paint }: Drawing, n: Node, { x, y, w, h }: Rect): void {
  const c = { x: x + w / 2, y: y + h / 2 }
  paint.polygon([{ x: c.x, y }, { x: x + w, y: c.y }, { x: c.x, y: y + h }, { x, y: c.y }], ink('card'), BORDER)
  if (n.type === 'merge') return
  const lines = wrap(n.label, { ...BODY, bold: true }, w * 0.6, 2)
  paint.lines(x, c.y - (lines.length * BODY_LH) / 2, w, lines, BODY_LH, { size: BODY.size, weight: 'medium', align: 'center' })
}

export function usecase({ paint }: Drawing, n: Node, r: Rect): void {
  paint.ellipse(r, ink('card'), BORDER)
  const lines = wrap(n.label, TITLE, r.w - 50, 3)
  paint.lines(r.x + 25, r.y + r.h / 2 - lines.length * 8, r.w - 50, lines, 16, { size: 12, weight: 'medium', align: 'center' })
}

/** Where a flow starts and ends. */
export function terminal({ paint }: Drawing, n: Node, r: Rect): void {
  const isStart = n.type === 'start'
  paint.rect(r, r.h / 2, isStart ? tint('ok', 0.12) : ink('sunk'), isStart ? line(ink('ok'), 1) : BORDER)
  paint.text(r.x + 10, r.y + r.h / 2 - 8, r.w - 20, n.label, { size: 12, weight: 'medium', ink: isStart ? 'ok' : 'fg', align: 'center' })
}

export function state({ paint }: Drawing, n: Node, { x, y, w, h }: Rect): void {
  const { entry, exit } = n.data
  paint.rect(box(x, y, w, h), 14, ink('card'), BORDER)
  const title = wrap(n.label, TITLE, w - 20, 3)
  const top = n.data.size && entry == null && exit == null ? Math.max(12, (h - title.length * TITLE_LH) / 2) : 12
  let at = paint.lines(x + 10, y + top, w - 20, title, TITLE_LH, { size: TITLE.size, weight: 'bold', align: 'center' })
  if (entry == null && exit == null) return
  at += 4
  paint.line(x, at, x + w, at, RULE)
  const actions = [entry != null && `entry / ${entry}`, exit != null && `exit / ${exit}`].filter((a) => a !== false)
  paint.lines(x + 12, at + 5, w - 24, actions, 16, { size: 10.5, mono: true, ink: 'fg2' })
}

/** A sticky note with a folded corner. */
export function note({ paint }: Pick<Drawing, 'paint'>, n: Node, { x, y, w, h }: Rect): void {
  const fold = 12
  const [right, bottom] = [x + w, y + h]
  const border = line(tint('note', 0.6), 1)
  paint.polygon([{ x, y }, { x: right - fold, y }, { x: right, y: y + fold }, { x: right, y: bottom }, { x, y: bottom }], tint('note', 0.16), border)
  paint.polyline([{ x: right - fold, y }, { x: right - fold, y: y + fold }, { x: right, y: y + fold }], border)
  wrap(noteText(n), BODY, w - 30, 12).forEach((l, i) => {
    paint.text(x + 12, y + 12 + i * BODY_LH, w - 24, l, { size: BODY.size, weight: i ? 'normal' : 'medium', ink: 'fg2' })
  })
}

/** A stick figure with its name. */
export function actor({ paint }: Drawing, n: Node, { x, y, w }: Rect): void {
  const c = x + w / 2
  const pen = line(FG, 1.6)
  paint.ellipse(box(c - 9, y + 2, 18, 18), ink('bg'), pen)
  paint.line(c, y + 20, c, y + 44, pen)
  paint.line(c - 16, y + 28, c + 16, y + 28, pen)
  paint.polyline([{ x: c - 13, y: y + 62 }, { x: c, y: y + 44 }, { x: c + 13, y: y + 62 }], pen)
  paint.text(x, y + 68, w, n.label, { size: 12, weight: 'bold', align: 'center' })
}

/** A process of a data flow: a circle with its number. */
export function process({ paint }: Drawing, n: Node, r: Rect): void {
  const { number, technology } = n.data
  paint.ellipse(r, ink('card'), BORDER)
  const x = r.x + 17
  const w = r.w - 34
  let y = r.y + r.h / 2 - 20
  if (number) {
    paint.text(x, y - 14, w, number, { size: 10.5, mono: true, ink: 'fg3', align: 'center' })
    paint.line(r.x + r.w / 2 - 28, y + 1, r.x + r.w / 2 + 28, y + 1, RULE)
    y += 6
  }
  y = paint.lines(x, y, w, wrap(n.label, { size: 12, bold: true }, w, 3), 16, { size: 12, weight: 'bold', align: 'center' })
  if (technology) paint.text(x, y, w, technology, { size: 10, ink: 'fg3', align: 'center' })
}

/** A store of a data flow: open at both sides. */
export function datastore({ paint }: Drawing, n: Node, r: Rect): void {
  const { x, y, w, h } = r
  const pen = line(ink('fg2'), 1.6)
  paint.rect(r, 0, ink('card'))
  paint.line(x, y, x + w, y, pen)
  paint.line(x, y + h, x + w, y + h, pen)
  paint.line(x + 46, y, x + 46, y + h, BORDER)
  paint.text(x, y + h / 2 - 8, 46, n.data.number || 'D', { size: 10.5, mono: true, ink: 'fg3', align: 'center' })
  paint.text(x + 54, y + h / 2 - 9, w - 60, n.label, { size: 12, weight: 'bold' })
}

export function externalEntity({ paint }: Drawing, n: Node, r: Rect): void {
  const { x, y, w } = r
  paint.rect(r, 2, ink('card'), line(ink('fg2'), 2))
  paint.icon(box(x + w / 2 - 7, y + 12, 14, 14), lucide('building-2'), ink('fg3'))
  paint.lines(x + 10, y + 32, w - 20, wrap(n.label, { size: 12, bold: true }, w - 20, 2), 16, { size: 12, weight: 'bold', align: 'center' })
}

/** A caption of a free drawing: the words alone. */
export function caption({ paint }: Drawing, n: Node, { x, y, w }: Rect): void {
  paint.lines(x, y + 4, w, wrap(n.label, TITLE, Math.min(w, 240), 4), TITLE_LH, { size: TITLE.size, weight: 'medium', align: 'center' })
}
