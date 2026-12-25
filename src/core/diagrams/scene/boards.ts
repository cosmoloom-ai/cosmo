/** Boxes with a drawing of their own: messages in bytes, cards, units of a rack, tasks of a plan, the parts of a screen. */

import { BAND_H, boardCard, CYCLE_W, INSTRUCTION_W, packetTable, RACK_W, tagWidth, UNIT_H } from '../contents'
import { BODY, BODY_LH, PAD, TITLE, TITLE_LH } from '../fonts'
import { Rect } from '../geometry'
import type { Diagram, Node } from '../model'
import { scheduleOf } from '../schedule'
import { lookOf } from '../shapes'
import { width, wrap } from '../text'
import { nodeGlyph } from './glyphs'
import { once, type Drawing } from './options'
import { BORDER, box, ink, line, lucide, RULE, tint } from './painter'
import { seriesInk } from './series'
import { tinted } from './shapes'
import type { Ink } from './types'

// ---- messages in bytes -----------------------------------------------------

export function packet({ paint }: Drawing, n: Node, r: Rect): void {
  const { x, y, w } = r
  const { columns, rows, more, bytes } = packetTable(n)
  const [place, type, name, order, note] = columns as [number, number, number, number, number]
  paint.rect(r, 6, ink('card'), BORDER)
  paint.rect(box(x + 0.5, y + 0.5, w - 1, 33.5), 6, ink('sunk'))
  paint.icon(box(x + 10, y + 10, 14, 14), lucide('binary'), ink('fg3'))
  const facts = [n.data.number, n.data.technology, `${bytes} B`].filter(Boolean).join(' · ')
  const right = Math.min(width(facts, { size: 10, mono: true }) + 2, w * 0.5)
  paint.text(x + 30, y + 9, w - 46 - right, n.label, { size: TITLE.size, weight: 'bold' })
  paint.text(x + w - 10 - right, y + 10, right, facts, { size: 10, mono: true, ink: 'fg3', align: 'right' })
  paint.line(x, y + 34, x + w, y + 34, BORDER)
  rows.forEach(([offset, ty, field, endian, says], i) => {
    const at = y + 38 + i * 20
    if (i) paint.line(x, at - 1, x + w, at - 1, line(tint('line', 0.7), 1))
    paint.text(x + 4, at + 2, place - 4, offset!, { size: 10, mono: true, ink: 'fg3', align: 'right' })
    paint.text(x + type, at + 1, name - type - 6, ty!, { size: BODY.size, mono: true, ink: 'blue' })
    paint.text(x + name, at + 1, order - name - 6, field!, { size: BODY.size, mono: true, weight: 'medium' })
    paint.text(x + order, at + 2, 20, endian!, { size: 10, mono: true, ink: 'fg3' })
    if (says) paint.text(x + note, at + 1, w - note - 8, says, { size: BODY.size, ink: 'fg2' })
  })
  if (more > 0) paint.text(x + type, y + 39 + rows.length * 20, w - type - 8, `… +${more}`, { size: BODY.size, ink: 'fg3' })
}

// ---- cards -----------------------------------------------------------------

/** A card of a board: its words at the left, its tags, and who has it. */
export function boardCardBox(drawing: Drawing, n: Node, r: Rect): void {
  const { paint } = drawing
  const { title, body, tags, owner } = boardCard(n)
  tinted(n.type === 'user-step' ? 'accent' : undefined, (fill, stroke) => paint.rect(r, 8, fill, stroke))
  const x = r.x + 12
  const w = r.w - 24
  let y = paint.lines(x, r.y + 10, w, title, TITLE_LH, { size: TITLE.size, weight: 'medium' })
  if (body.length) y = paint.lines(x, y + 4, w, body, BODY_LH, { size: BODY.size, ink: 'fg2' })
  for (const row of tags) {
    let at = x
    for (const tag of row) {
      const wide = tagWidth(tag)
      paint.rect(box(at, y + 4, wide, 17), 4, tint('blue', 0.12))
      paint.text(at + 6, y + 6, wide - 10, tag, { size: 10, weight: 'medium', ink: 'blue' })
      at += wide + 4
    }
    y += 22
  }
  if (!owner) return
  paint.icon(box(x, y + 6, 12, 12), lucide('user-round'), ink('fg3'))
  paint.text(x + 17, y + 5, w - 17, owner, { size: 10.5, ink: 'fg3' })
}

// ---- a rack ----------------------------------------------------------------

const UNIT_INKS: Record<string, Ink> = { 'server-unit': 'blue', 'switch-unit': 'accent', 'storage-unit': 'violet', 'firewall-unit': 'danger', ups: 'ok', pdu: 'warn' }

export function rackUnit({ paint, opts }: Drawing, n: Node, r: Rect): void {
  const b = Rect.inflate(r, -1)
  const color = UNIT_INKS[n.type]
  paint.rect(b, 3, ink('card'))
  paint.rect(b, 3, color ? tint(color, 0.1) : ink('sunk'), color ? line(tint(color, 0.55), 1) : BORDER)
  if (n.type === 'blank-panel') return
  const middle = r.y + r.h / 2
  paint.icon(box(r.x + 10, middle - 7, 14, 14), nodeGlyph(n, opts) ?? lucide(lookOf(n.type)!.icon), ink(color ?? 'fg3'))
  const facts = n.data.technology ? Math.min(110, width(n.data.technology, { size: 10, mono: true }) + 2) : 0
  paint.text(r.x + 32, middle - 8, r.w - 90 - facts, n.label, { size: 11.5, weight: 'medium' })
  if (facts) paint.text(r.x + r.w - 48 - facts, middle - 7, facts, n.data.technology!, { size: 10, mono: true, ink: 'fg3', align: 'right' })
  if (n.type === 'switch-unit' || n.type === 'patch-panel') for (let i = 0; i < 4; i++) paint.rect(box(r.x + r.w - 40 + i * 8, middle - 3, 6, 6), 1, ink('sunk'), line(ink('fg3'), 0.8))
  else for (const [i, one] of (['ok', color ?? 'fg4'] as const).entries()) paint.ellipse(box(r.x + r.w - 24 + i * 10, middle - 2.5, 5, 5), ink(one))
}

/** The rails, and the numbers of the height units from the ground up. */
export function rackFrame({ paint }: Drawing, n: Node, r: Rect): void {
  paint.rect(r, 8, ink('sunk'), line(ink('fg3'), 2))
  paint.icon(box(r.x + 12, r.y + 12, 14, 14), lucide('server'), ink('fg3'))
  paint.text(r.x + 32, r.y + 11, r.w - 44, n.label, { size: 12, weight: 'bold' })
  const units = Math.floor((r.h - 40 - 20) / UNIT_H + 0.01)
  const left = r.x + (r.w - RACK_W) / 2
  for (const x of [left, left + RACK_W]) paint.line(x, r.y + 40, x, r.y + 40 + units * UNIT_H, line(ink('fg4'), 1))
  for (let i = 0; i < units; i++) paint.text(r.x + 4, r.y + 40 + i * UNIT_H + 6, left - r.x - 9, String(units - i), { size: 9.5, mono: true, ink: 'fg4', align: 'right' })
}

// ---- plans and processors --------------------------------------------------

/** Earliest and latest times around a task; what cannot wait is red. */
export function pertTask(drawing: Drawing, n: Node, r: Rect): void {
  const { paint } = drawing
  const time = once(drawing, scheduleOf).get(n.id)
  const isCritical = time?.slack === 0
  const { x, y, w, h } = r
  paint.rect(r, 6, ink('card'))
  paint.rect(r, 6, isCritical ? tint('danger', 0.07) : null, isCritical ? line(ink('danger'), 1.4) : BORDER)
  const third = w / 3
  const bottom = y + h - 26
  const pen = isCritical ? line(tint('danger', 0.4), 1) : RULE
  for (const at of [y + 26, bottom]) paint.line(x, at, x + w, at, pen)
  for (const i of [1, 2]) for (const at of [y, bottom]) paint.line(x + i * third, at, x + i * third, at + 26, pen)
  const cell = (i: number, at: number, value: number | null | undefined, isBold = false): void => paint.text(x + i * third + 4, at + 6, third - 8, value === null || value === undefined ? '?' : String(Math.round(value * 100) / 100), { size: 11, mono: true, align: 'center', weight: isBold ? 'bold' : 'normal', ink: isBold ? 'fg' : 'fg2' })
  cell(0, y, time?.start)
  cell(1, y, n.data.duration ?? null, true)
  cell(2, y, time?.end)
  cell(0, bottom, time?.latestStart)
  cell(1, bottom, time?.slack, true)
  cell(2, bottom, time?.latestEnd)
  const title = wrap(n.label, TITLE, w - 2 * PAD, 2)
  paint.lines(x + PAD, y + 26 + (h - 52 - title.length * TITLE_LH) / 2, w - 2 * PAD, title, TITLE_LH, { size: TITLE.size, weight: 'bold', align: 'center' })
}

/** An instruction and what it does in each cycle. */
export function instruction(drawing: Drawing, n: Node, r: Rect): void {
  const { paint } = drawing
  const stages = n.data.stages ?? []
  const names = once(drawing, stagesIn)
  paint.text(r.x, r.y + 8, INSTRUCTION_W - 10, n.label, { size: 11.5, mono: true, weight: 'medium' })
  const first = Math.max(1, n.data.cycle ?? 1) - 1
  const last = first + Math.max(1, stages.length)
  for (let i = 0; i < last; i++) {
    const cell = box(r.x + INSTRUCTION_W + i * CYCLE_W + 1, r.y + 2, CYCLE_W - 2, r.h - 4)
    const stage = stages[i - first]
    if (stage === undefined) paint.rect(cell, 3, null, line(tint('line', 0.6), 1))
    else {
      const color: Ink = isStall(stage) ? 'fg4' : seriesInk(names.indexOf(stage))
      paint.rect(cell, 3, ink('card'))
      paint.rect(cell, 3, tint(color, 0.16), line(tint(color, 0.6), 1))
      paint.text(cell.x, cell.y + 6, cell.w, stage, { size: 10.5, weight: 'medium', align: 'center', ink: isStall(stage) ? 'fg3' : 'fg' })
    }
  }
}
const stagesIn = (d: Diagram): string[] => [...new Set(d.nodes.flatMap((n) => (n.type === 'instruction' ? (n.data.stages ?? []) : [])).filter((stage) => !isStall(stage)))]
const isStall = (stage: string): boolean => /^(stall|bubble|nop|-|–|)$/i.test(stage.trim())

// ---- marks and boxes of notations ------------------------------------------

/** Logical signs as lines, for the letters of a font are too small for a circle. */
const OPERATORS: Record<string, string> = { and: 'M-8 7L0 -8L8 7', or: 'M-8 -7L0 8L8 -7', xor: 'M-7 -7L7 7M7 -7L-7 7' }

export function connector({ paint }: Drawing, n: Node, r: Rect): void {
  paint.ellipse(r, ink('card'), line(ink('fg2'), 1.4))
  const operator = OPERATORS[n.label.trim().toLowerCase()]
  const c = Rect.center(r)
  if (operator) paint.path(operator.replace(/(-?\d+) (-?\d+)/g, (_, x, y) => `${c.x + Number(x)} ${c.y + Number(y)}`), null, line(ink('fg'), 2.2))
  else paint.text(r.x + 3, c.y - 8, r.w - 6, n.label, { size: 11, weight: 'bold', align: 'center' })
}

/** An instrument of a plant: a circle with its tag, `PT-101` as PT over 101. */
export function instrument({ paint }: Drawing, n: Node, r: Rect): void {
  paint.ellipse(r, ink('card'), line(ink('fg'), 1.5))
  const [, letters, number] = /^([A-Za-z]{1,5})[\s-]*(\d.*)$/.exec(n.label.trim()) ?? []
  const lines = letters ? [letters, number!] : wrap(n.label, { size: 11, bold: true }, r.w - 14, 2)
  if (lines.length > 1) paint.line(r.x, r.y + r.h / 2, r.x + r.w, r.y + r.h / 2, line(ink('fg'), 1))
  lines.forEach((text, i) => paint.text(r.x + 7, r.y + r.h / 2 + (lines.length > 1 ? (i ? 4 : -19) : -8), r.w - 14, text, { size: 11, weight: 'bold', align: 'center' }))
}

/** An object that takes part: its name is underlined. */
export function objectBox({ paint }: Drawing, n: Node, r: Rect): void {
  paint.rect(r, 2, ink('card'), BORDER)
  const w = Math.min(r.w - 16, width(n.label, TITLE))
  paint.text(r.x + 8, r.y + r.h / 2 - 9, r.w - 16, n.label, { size: TITLE.size, weight: 'bold', align: 'center' })
  paint.line(r.x + (r.w - w) / 2, r.y + r.h / 2 + 8, r.x + (r.w + w) / 2, r.y + r.h / 2 + 8, line(ink('fg'), 1))
}

/** A task two parties do together: the one who begins above, the other in the darker band. */
export function choreographyTask({ paint }: Drawing, n: Node, r: Rect): void {
  const { x, y, w, h } = r
  const [first = '', other = ''] = n.data.elements ?? []
  paint.rect(r, 10, ink('card'), BORDER)
  const bottom = y + h - BAND_H
  paint.path(`M${x} ${bottom}L${x + w} ${bottom}L${x + w} ${y + h - 10}Q${x + w} ${y + h} ${x + w - 10} ${y + h}L${x + 10} ${y + h}Q${x} ${y + h} ${x} ${y + h - 10}Z`, tint('fg3', 0.22))
  for (const at of [y + BAND_H, bottom]) paint.line(x, at, x + w, at, BORDER)
  paint.text(x + 8, y + 4, w - 16, first, { size: 11, align: 'center' })
  paint.text(x + 8, bottom + 4, w - 16, other, { size: 11, align: 'center' })
  const title = wrap(n.label, TITLE, w - 20, 3)
  paint.lines(x + 10, y + BAND_H + (h - 2 * BAND_H - title.length * TITLE_LH) / 2, w - 20, title, TITLE_LH, { size: TITLE.size, weight: 'bold', align: 'center' })
}

// ---- pictures --------------------------------------------------------------

/** A number that says it all, and what it is. */
export function figure({ paint, d }: Drawing, n: Node, r: Rect): void {
  const color = seriesInk(d.nodes.filter((one) => one.type === 'figure').findIndex((one) => one.id === n.id))
  paint.rect(r, 12, ink('card'), BORDER)
  paint.rect(box(r.x + 14, r.y + 14, 28, 4), 2, ink(color))
  paint.text(r.x + 14, r.y + 22, r.w - 28, n.data.value ?? '?', { size: 34, weight: 'bold' })
  const y = paint.lines(r.x + 14, r.y + 66, r.w - 28, wrap(n.label, TITLE, 160, 2), TITLE_LH, { size: TITLE.size, weight: 'medium' })
  if (n.description) paint.lines(r.x + 14, y, r.w - 28, wrap(n.description, BODY, 160, 3), BODY_LH, { size: BODY.size, ink: 'fg3' })
}

export function heading({ paint }: Drawing, n: Node, r: Rect): void {
  paint.text(r.x, r.y + 2, r.w, n.label, { size: 22, weight: 'bold' })
}

/** A circle with an icon or a number, its words below. */
export function medallion({ paint, opts }: Drawing, n: Node, r: Rect): void {
  const c = box(r.x + r.w / 2 - 36, r.y, 72, 72)
  paint.ellipse(c, ink('card'))
  paint.ellipse(c, tint('accent', 0.14), line(ink('accent'), 2))
  const icon = nodeGlyph(n, opts)
  if (icon) paint.icon(box(c.x + 22, c.y + 22, 28, 28), icon, ink('accent'))
  else paint.text(c.x + 6, c.y + 20, c.w - 12, n.data.number ?? n.data.value ?? n.label.slice(0, 1), { size: 24, weight: 'bold', align: 'center', ink: 'accent_text' })
  const y = paint.lines(r.x + 2, r.y + 80, r.w - 4, wrap(n.label, TITLE, 136, 2), TITLE_LH, { size: TITLE.size, weight: 'bold', align: 'center' })
  if (n.description) paint.lines(r.x + 2, y, r.w - 4, wrap(n.description, BODY, 136, 3), BODY_LH, { size: BODY.size, ink: 'fg2', align: 'center' })
}

/** An atom: its letters stand on the ground of the canvas, so that bonds end beside them. A corner without a name shows nothing. */
export function atom({ paint }: Drawing, n: Node, r: Rect): void {
  if (!n.label.trim()) return
  const color: Record<string, Ink> = { O: 'danger', N: 'blue', S: 'warn', F: 'ok', Cl: 'ok', Br: 'orange', P: 'orange' }
  const text = n.label.replace(/(?<=[A-Za-z)])\d+/g, (digits) => [...digits].map((digit) => '₀₁₂₃₄₅₆₇₈₉'[Number(digit)]).join('')).replace(/\+$/, '⁺').replace(/-$/, '⁻')
  paint.text(r.x, r.y + 1, r.w, text, { size: 16, weight: 'medium', align: 'center', ink: color[/^H?\d?([A-Z][a-z]?)/.exec(n.label)?.[1] ?? ''] ?? 'fg' })
}

// ---- the parts of a screen -------------------------------------------------

export function widget({ paint, opts }: Drawing, n: Node, r: Rect): void {
  const { x, y, w, h } = r
  const middle = y + h / 2
  const words = (at: number, top: number, room: number, text: string, color: Ink = 'fg', weight: 'normal' | 'medium' = 'normal'): void => paint.text(at, top, room, text, { size: 12, ink: color, weight })
  switch (n.type) {
    case 'button': {
      const isQuiet = n.data.marker === 'secondary'
      paint.rect(r, 8, ink(isQuiet ? 'card' : 'fg'), isQuiet ? BORDER : null)
      return paint.text(x + 8, middle - 8, w - 16, n.label, { size: 12, weight: 'medium', align: 'center', ink: isQuiet ? 'fg' : 'bg' })
    }
    case 'text-field':
    case 'dropdown':
      words(x, y, w, n.label, 'fg2')
      paint.rect(box(x, y + 20, w, h - 20), 8, ink('card'), BORDER)
      words(x + 12, y + 20 + (h - 20) / 2 - 8, w - 40, n.data.value ?? '', 'fg3')
      if (n.type === 'dropdown') paint.icon(box(x + w - 26, y + 20 + (h - 20) / 2 - 7, 14, 14), lucide('chevron-down'), ink('fg3'))
      return
    case 'checkbox':
      paint.rect(box(x, middle - 8, 16, 16), 4, ink('card'), line(ink('fg3'), 1.2))
      if (n.data.value) paint.icon(box(x + 2, middle - 6, 12, 12), lucide('check'), ink('fg'))
      return words(x + 24, middle - 8, w - 24, n.label)
    case 'toggle':
      paint.rect(box(x, middle - 9, 32, 18), 9, ink(n.data.value ? 'fg' : 'fg4'))
      paint.ellipse(box(x + (n.data.value ? 16 : 2), middle - 7, 14, 14), ink('card'))
      return words(x + 42, middle - 8, w - 42, n.label)
    case 'image':
      paint.rect(r, 6, ink('sunk'), BORDER)
      paint.line(x, y, x + w, y + h, RULE)
      paint.line(x + w, y, x, y + h, RULE)
      if (Math.min(w, h) >= 44) {
        paint.rect(box(x + w / 2 - 16, middle - 16, 32, 32), 8, ink('sunk'))
        paint.icon(box(x + w / 2 - 10, middle - 10, 20, 20), nodeGlyph(n, opts) ?? lucide('image'), ink('fg3'))
      }
      return
    case 'item-list': {
      const rows = n.data.elements?.length ? n.data.elements : [n.label, '', '']
      const each = (h - 8) / Math.max(1, rows.length)
      paint.rect(r, 8, ink('card'), BORDER)
      rows.forEach((row, i) => {
        const at = y + 4 + i * each
        if (i) paint.line(x, at, x + w, at, RULE)
        if (row) words(x + 12, at + each / 2 - 8, w - 24, row)
        else paint.rect(box(x + 12, at + each / 2 - 4, w * 0.6, 8), 4, ink('sunk'))
      })
      return
    }
    case 'nav-bar': {
      paint.rect(r, 0, ink('card'), BORDER)
      const own = width(n.label, TITLE)
      paint.text(x + 14, middle - 9, own + 1, n.label, { size: TITLE.size, weight: 'bold' })
      let at = x + own + 38
      for (const item of n.data.elements ?? []) {
        const room = width(item, { size: 12 }) + 1
        if (at + room > x + w - 6) break
        words(at, middle - 8, room, item, 'fg2')
        at += room + 20
      }
      return
    }
    default:
      paint.rect(r, 10, ink('card'), BORDER)
      paint.text(x + 12, y + 10, w - 24, n.label, { size: 11, ink: 'fg3' })
  }
}
