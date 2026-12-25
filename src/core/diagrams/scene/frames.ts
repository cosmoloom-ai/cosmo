/** Frames: the boxes other nodes sit in. */

import { Rect } from '../geometry'
import { domainInk } from '../hw'
import type { Node } from '../model'
import { formatCount, repeatText } from '../nn'
import { width } from '../text'
import { rackFrame } from './boards'
import type { Drawing } from './options'
import { BORDER, box, dashed, ink, line, lucide, RULE, tint } from './painter'
import type { Icon, Ink, Paint, Stroke } from './types'

/** Frames of a circuit by what they group. */
const SCOPE_ICONS: Record<string, string> = {
  board: 'circuit-board',
  'power-domain': 'zap',
  shield: 'shield-half',
  subsystem: 'boxes',
  'clock-domain': 'clock',
}

interface FrameLook {
  fill: Paint
  border: Stroke
  icon: Icon | null
  /** Colour of the icon. */
  color: Ink
  text?: Ink
  /** Small facts after the title. */
  chips: (string | null | undefined | false)[]
}

const PLAIN = tint('sunk', 0.4)

function look({ kind, opts }: Drawing, n: Node): FrameLook {
  const d = n.data
  if (n.type === 'block') {
    const chips = [d.layer && !n.label.includes(d.layer) && d.layer, repeatText(d.repeat), d.paramCount != null && formatCount(d.paramCount)]
    return { fill: PLAIN, border: dashed(ink('line_strong'), 1, 5, 4), icon: lucide('layers'), color: 'accent', chips }
  }
  if (n.type === 'trust-boundary') {
    return { fill: tint('danger', 0.03), border: dashed(ink('danger'), 1.2, 6, 4), icon: lucide('shield-alert'), color: 'danger', text: 'danger', chips: [] }
  }
  const scope = d.scope && Object.hasOwn(SCOPE_ICONS, d.scope) ? d.scope : d.clockDomain ? 'clock-domain' : null
  if (scope && (d.clockDomain || kind === 'hw-schematic' || kind === 'fpga-block')) {
    const isClock = scope === 'clock-domain'
    const color: Ink = isClock ? domainInk(d.clockDomain || n.label) : scope === 'power-domain' ? 'danger' : 'line_strong'
    return {
      fill: PLAIN,
      border: isClock || scope === 'shield' ? dashed(ink(color), 1.2, 6, 4) : line(ink(color), 1),
      icon: lucide(SCOPE_ICONS[scope]!),
      color: color === 'line_strong' ? 'fg3' : color,
      chips: [d.voltage, d.clockDomain !== n.label && d.clockDomain, d.frequency, d.technology],
    }
  }
  const path = opts.packIcon?.(n)
  return {
    fill: d.exposure === 'public' ? tint('blue', 0.04) : d.exposure === 'isolated' ? tint('violet', 0.04) : PLAIN,
    border: dashed(ink('line_strong'), 1.2, 6, 4),
    icon: n.type === 'system' ? null : path ? { kind: 'file', path } : lucide(d.provider ? 'cloud' : 'layers'),
    color: 'fg3',
    chips: [d.technology && `[${d.technology}]`, d.region],
  }
}

type Draw = (drawing: Drawing, n: Node, r: Rect) => void

/** The title of a frame at the left, or in its middle. */
const title = ({ paint }: Drawing, n: Node, { x, y, w }: Rect, align: 'left' | 'center' = 'left'): void => paint.text(x + 14, y + 10, w - 28, n.label, { size: 12, weight: 'bold', align })

/** The name of a frame without corners, in a gap of its border: `x` is the middle of the room it has there. */
function onBorder({ paint }: Drawing, n: Node, x: number, y: number, most: number): void {
  const wide = Math.min(most, width(n.label, { size: 11.5, bold: true }) + 16)
  const chip = box(x - wide / 2, y - 10, wide, 20)
  paint.rect(chip, 10, ink('bg'))
  paint.text(chip.x + 6, chip.y + 2, wide - 12, n.label, { size: 11.5, weight: 'bold', align: 'center', ink: 'fg2' })
}

/** Frames with a look of their own. */
const DRAW: Record<string, Draw> = {
  package: drawPackage,
  rack: rackFrame,
  lane(drawing, n, r) {
    drawing.paint.rect(r, 4, tint('sunk', 0.3), BORDER)
    title(drawing, n, r)
  },
  column: board,
  activity: board,
  structure(drawing, n, r) {
    drawing.paint.rect(r, 4, ink('card'), BORDER)
    title(drawing, n, r, 'center')
  },
  'browser-window'({ paint }, n, r) {
    paint.rect(r, 10, ink('card'), BORDER)
    paint.line(r.x, r.y + 38, Rect.right(r), r.y + 38, RULE)
    for (const [i, color] of (['danger', 'warn', 'ok'] as const).entries()) paint.ellipse(box(r.x + 14 + i * 16, r.y + 14, 10, 10), tint(color, 0.75))
    const bar = box(r.x + 72, r.y + 8, Math.max(40, r.w - 90), 22)
    paint.rect(bar, 11, ink('sunk'))
    paint.text(bar.x + 12, bar.y + 4, bar.w - 24, n.data.route || n.label, { size: 11, ink: 'fg3' })
  },
  'phone-screen'({ paint }, n, r) {
    paint.rect(r, 30, ink('card'), line(ink('fg3'), 3))
    paint.text(r.x + 26, r.y + 10, r.w - 52, n.label, { size: 10.5, weight: 'medium', align: 'center', ink: 'fg3' })
    if (r.w > 120) paint.rect(box(r.x + r.w / 2 - 34, Rect.bottom(r) - 10, 68, 4), 2, ink('fg4'))
  },
  cell(drawing, n, r) {
    // Not rounder than its members leave room for.
    drawing.paint.rect(r, Math.min(110, r.w / 2, r.h / 2), ink('card'), line(tint('accent', 0.55), 1.3))
    // Below: what a station is reached by comes from above.
    onBorder(drawing, n, r.x + r.w / 2, Rect.bottom(r), r.w - 8)
  },
  coverage(drawing, n, r) {
    const [right, bottom] = [Rect.right(r), Rect.bottom(r)]
    const cut = Math.min(84, r.w / 4, r.h / 3)
    const corners = [[r.x + cut, r.y], [right - cut, r.y], [right, r.y + cut], [right, bottom - cut], [right - cut, bottom], [r.x + cut, bottom], [r.x, bottom - cut], [r.x, r.y + cut]].map(([x, y]) => ({ x: x!, y: y! }))
    drawing.paint.polygon(corners, tint('ok', 0.1), line(tint('ok', 0.6), 1.5))
    onBorder(drawing, n, r.x + r.w / 2, r.y, r.w - 2 * cut)
  },
  panel({ paint }, _, r) {
    paint.rect(r, 10, ink('card'), BORDER)
  },
}

/** A column of cards, with how many there are. */
function board(drawing: Drawing, n: Node, r: Rect): void {
  const { paint } = drawing
  paint.rect(r, 10, tint('sunk', 0.7), RULE)
  const count = drawing.kind === 'kanban' ? String(n.data.contains?.length ?? 0) + (n.data.value ? ` / ${n.data.value}` : '') : ''
  const w = count ? width(count, { size: 11, mono: true }) + 2 : 0
  paint.text(r.x + 14, r.y + 10, r.w - 36 - w, n.label, { size: 12.5, weight: 'bold' })
  if (count) paint.text(Rect.right(r) - 14 - w, r.y + 11, w, count, { size: 11, mono: true, ink: 'fg3', align: 'right' })
}

export function drawFrame(drawing: Drawing, n: Node, r: Rect): void {
  const own = Object.hasOwn(DRAW, n.type) ? DRAW[n.type] : null
  if (own) return own(drawing, n, r)
  const { paint } = drawing
  const { fill, border, icon, color, text = 'fg2', chips } = look(drawing, n)
  paint.rect(r, 14, fill, border)
  const right = Rect.right(r) - 12
  let x = r.x + 12
  if (icon) {
    paint.icon(box(x, r.y + 11, 14, 14), icon, ink(color))
    x += 20
  }
  const labelW = Math.min(width(n.label, { size: 11.5, bold: true }), right - x)
  paint.text(x, r.y + 10, labelW + 0.5, n.label, { size: 11.5, weight: 'bold', ink: text })
  x += labelW + 8
  for (const chip of chips) {
    if (!chip) continue
    const w = width(chip, { size: 10, mono: true })
    if (x + w > right) break
    paint.text(x, r.y + 11, w, chip, { size: 10, mono: true, ink: 'fg3' })
    x += w + 8
  }
  if (n.description) paint.text(r.x + 12, r.y + 26, r.w - 24, n.description, { size: 10.5, ink: 'fg3' })
}

/** A package with its members: the tab carries the name. */
function drawPackage({ paint }: Drawing, n: Node, r: Rect): void {
  const tab = Math.min(width(n.label, { size: 11.5, bold: true }) + 34, r.w * 0.7)
  paint.rect(box(r.x, r.y, tab, 24), 6, ink('sunk'), BORDER)
  paint.rect(box(r.x, r.y + 23, r.w, r.h - 23), 12, tint('sunk', 0.45), BORDER)
  paint.icon(box(r.x + 8, r.y + 6, 12, 12), lucide('folder'), ink('fg3'))
  paint.text(r.x + 24, r.y + 5, tab - 28, n.label, { size: 11.5, weight: 'bold' })
}
