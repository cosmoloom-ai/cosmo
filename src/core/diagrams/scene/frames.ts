/** Frames: the boxes other nodes sit in. */

import { Rect } from '../geometry'
import { domainInk } from '../hw'
import type { Node } from '../model'
import { formatCount, repeatText } from '../nn'
import { width } from '../text'
import type { Drawing } from './options'
import { BORDER, box, dashed, ink, line, lucide, tint } from './painter'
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

export function drawFrame(drawing: Drawing, n: Node, r: Rect): void {
  if (n.type === 'package') {
    drawPackage(drawing, n, r)
    return
  }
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
