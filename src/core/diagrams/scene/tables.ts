/** Boxes with rows: classes, entities, screens, layers of a model, parts of a circuit. */

import { Rect } from '../geometry'
import { partLook, PIN_STUB, pinBox, subLine, type PinSpot } from '../hw'
import { memberText } from '../members'
import type { Node } from '../model'
import { family, formatCount, layerType, paramsText, repeatText } from '../nn'
import { BODY, CODE, hasLayerFooter, isMobile, LAYER_W, TITLE } from '../size'
import { width, wrap } from '../text'
import { badges } from './cards'
import { textOr, typeName, type Drawing } from './options'
import { BORDER, box, dashed, ink, line, lucide, RULE, tint } from './painter'
import type { Ink } from './types'

const STEREOTYPES: Record<string, string> = { interface: 'interface', enum: 'enumeration' }

export function classBox({ paint }: Drawing, n: Node, r: Rect): void {
  const { x, y, w } = r
  const { attributes, methods, values, abstract } = n.data
  const stereotype = STEREOTYPES[n.type] ?? n.data.stereotype
  const head = stereotype != null ? 45 : 32
  paint.rect(r, 6, ink('card'), BORDER)
  paint.rect(box(x + 0.5, y + 0.5, w - 1, head - 0.5), 6, ink('sunk'))
  if (stereotype != null) paint.text(x, y + 8, w, `«${stereotype}»`, { size: 10, ink: 'fg3', align: 'center' })
  paint.text(x + 8, y + head - 24, w - 16, n.label, { size: TITLE.size, weight: 'bold', italic: abstract === true, align: 'center' })

  let top = y + head
  const compartment = (rows: string[], border: typeof RULE): void => {
    paint.line(x, top, x + w, top, border)
    paint.lines(x + 10, top + 4, w - 20, rows, 18, { size: BODY.size, mono: true })
    top += 8 + 18 * Math.max(1, rows.length)
  }
  if (n.type === 'enum') {
    compartment(values ?? [], BORDER)
  } else {
    compartment((attributes ?? []).map((m) => memberText(m, false)), BORDER)
    compartment((methods ?? []).map((m) => memberText(m, true)), RULE)
  }
  badges({ paint }, n, r)
}

export function entityBox({ paint }: Drawing, n: Node, r: Rect): void {
  const { x, y, w } = r
  paint.rect(r, 6, ink('card'), BORDER)
  paint.rect(box(x + 0.5, y + 0.5, w - 1, 31.5), 6, ink('sunk'))
  paint.icon(box(x + 10, y + 9, 14, 14), lucide('table-2'), ink('fg3'))
  paint.text(x + 30, y + 8, w - 40, n.label, { size: TITLE.size, weight: 'bold', mono: true })
  paint.line(x, y + 32, x + w, y + 32, BORDER)
  ;(n.data.columns ?? []).forEach((c, i) => {
    const at = y + 36 + 20 * i
    if (c.pk) paint.text(x + 8, at + 2, 22, 'PK', { size: 9, weight: 'bold', mono: true, ink: 'warn' })
    else if (c.fk != null) paint.text(x + 8, at + 2, 22, 'FK', { size: 9, weight: 'bold', mono: true, ink: 'accent_text' })
    const type = Math.min(width(c.type, CODE), w * 0.45)
    paint.text(x + 32, at, w - 44 - type, `${c.name}${c.nullable ? '?' : ''}`, { size: BODY.size, weight: c.pk ? 'bold' : 'normal', mono: true })
    paint.text(x + w - 10 - type, at, type, c.type, { size: BODY.size, mono: true, ink: 'fg3', align: 'right' })
  })
  badges({ paint }, n, r)
}

/** A screen of the product with its elements. */
export function screenBox({ paint }: Drawing, n: Node, r: Rect): void {
  const { x, y, w } = r
  const { platform, route, elements } = n.data
  paint.rect(r, isMobile(platform) ? 16 : 8, ink('card'), BORDER)
  paint.text(x + 12, y + 10, w - 24, n.label, { size: TITLE.size, weight: 'bold' })
  // the route, else the platform the node names: never a guessed one
  paint.text(x + 12, y + 28, w - 24, route || platform || '', { size: 10, mono: true, ink: 'fg3' })
  if (!elements?.length) paint.rect(box(x + 12, y + 52, w - 24, 20), 4, ink('sunk'))
  elements?.forEach((element, i) => {
    const at = y + 52 + 26 * i
    paint.rect(box(x + 12, at, w - 24, 20), 4, ink('bg'), RULE)
    paint.text(x + 18, at + 3, w - 36, element, { size: 10.5, ink: 'fg2' })
  })
}

/** A layer (or a block drawn closed) of a model: its type in the family's colour, name, parameters, output shape and count. */
export function layerCard({ paint, opts }: Drawing, n: Node, r: Rect): void {
  const { x, y, w, h } = r
  const { icon, ink: color } = family(n)
  const right = x + w
  paint.rect(r, 6, ink('card'), n.type === 'block' ? dashed(ink('line_strong'), 1, 5, 3) : BORDER)
  paint.rect(box(x, y, 3, h), 1.5, ink(color))
  paint.rect(box(x + 9, y + 6, 20, 20), 4, tint(color, 0.14))
  paint.icon(box(x + 13, y + 10, 12, 12), lucide(icon), ink(color))

  const type = layerType(n) || typeName(opts.t, n.type)
  const typeW = Math.min(110, width(type, { size: 10.5, mono: true, bold: true }))
  paint.text(x + 34, y + 9, typeW, type, { size: 10.5, weight: 'bold', mono: true, ink: color })
  const repeat = repeatText(n.data.repeat)
  const repeatW = repeat ? width(repeat, { size: 10, mono: true }) + 12 : 0
  if (repeat) {
    paint.rect(box(right - repeatW - 8, y + 7, repeatW, 18), 4, tint('accent', 0.12))
    paint.text(right - repeatW - 8, y + 9, repeatW, repeat, { size: 10, weight: 'bold', mono: true, ink: 'accent_text', align: 'center' })
  }
  if (n.label !== type) paint.text(x + 40 + typeW, y + 8, w - 52 - typeW - repeatW, n.label, { size: 11.5, weight: 'bold' })

  let at = y + 32
  const params = paramsText(n.data.params, 6)
  if (params) {
    paint.line(x + 3, at, right, at, RULE)
    at = paint.lines(x + 10, at + 4, w - 20, wrap(params, CODE, LAYER_W - 20, 2), 16, { size: 10.5, mono: true, ink: 'fg2' }) + 4
  }
  if (hasLayerFooter(n)) {
    const { outShape, paramCount } = n.data
    paint.line(x + 3, at, right, at, RULE)
    const count = paramCount === undefined ? '' : paramCount === null ? '?' : formatCount(paramCount)
    const countW = width(count, { size: 10.5, mono: true })
    paint.text(x + 10, at + 4, w - 30 - countW, outShape === undefined ? '' : `→ ${outShape ?? '?'}`, { size: 10.5, mono: true, ink: 'fg3' })
    paint.text(right - 10 - countW, at + 4, countW, count, { size: 10.5, mono: true, ink: 'fg3', align: 'right' })
  }
  badges({ paint }, n, r)
}

const pinInk = (p: PinSpot): Ink => {
  if (p.dir === 'power' || p.iface === 'reset') return 'danger'
  if (p.dir === 'gnd') return 'fg2'
  return p.iface === 'clock' ? 'warn' : 'edge'
}

/** A part of a circuit or a block of an FPGA design, with its pins. */
export function pinCard({ paint, opts }: Drawing, n: Node, r: Rect): void {
  const { x, y, w } = r
  const { pins, head } = pinBox(n)
  const kind = (n.type === 'part' ? n.data.part : n.data.ipType) || (n.type === 'part' ? 'other' : 'module')
  const { ink: color, icon } = partLook(kind)
  paint.rect(r, 6, ink('card'), BORDER)
  paint.rect(box(x, y, w, 3), 1.5, ink(color))
  paint.rect(box(x + 8, y + 7, 20, 20), 4, tint(color, 0.14))
  paint.icon(box(x + 12, y + 11, 12, 12), lucide(icon), ink(color))
  const kindText = textOr(opts.t, `dpart.${kind}`, kind)
  const kindW = width(kindText, { size: 10 })
  paint.text(x + w - 8 - kindW, y + 10, kindW, kindText, { size: 10, ink: 'fg3', align: 'right' })
  paint.text(x + 34, y + 9, w - 52 - kindW, n.label, { size: 11.5, weight: 'bold' })
  paint.text(x + 10, y + 28, w - 20, subLine(n), { size: 10, mono: true, ink: 'fg2' })
  if (n.description && !pins.some((p) => p.side === 'l' || p.side === 'r')) {
    paint.lines(x + 10, y + head + 6, w - 20, wrap(n.description, BODY, w - 20, 3), 16, { size: BODY.size, ink: 'fg2' })
  }
  for (const p of pins) drawPin({ paint }, p, x + p.x, y + p.y, w)
  badges({ paint }, n, r)
}

function drawPin({ paint }: Pick<Drawing, 'paint'>, p: PinSpot, x: number, y: number, w: number): void {
  const pen = line(ink(pinInk(p)), 1.4)
  const style = { size: 10, mono: true, ink: p.dir === 'power' || p.dir === 'gnd' ? 'fg3' : 'fg2' } as const
  const half = w / 2 - 8
  switch (p.side) {
    case 'l':
      paint.line(x - PIN_STUB, y, x, y, pen)
      paint.text(x + 6, y - 7, half, p.text, style)
      return
    case 'r':
      paint.line(x, y, x + PIN_STUB, y, pen)
      paint.text(x - 6 - half, y - 7, half, p.text, { ...style, align: 'right' })
      return
    case 't':
      paint.line(x, y - PIN_STUB, x, y, pen)
      paint.text(x + 4, y - PIN_STUB - 9, 64, p.text, style)
      return
    case 'b':
      paint.line(x, y, x, y + PIN_STUB, pen)
      paint.text(x + 4, y + 1, 64, p.text, style)
  }
}
