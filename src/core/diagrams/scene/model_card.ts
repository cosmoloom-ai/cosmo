/** The summary of a model above its drawing. */

import type { Rect } from '../geometry'
import { fmtNum, type Diagram } from '../model'
import { formatCount, modelView } from '../nn'
import { techLogo } from './glyphs'
import type { Drawing } from './options'
import { BORDER, box, ink, lucide, RULE } from './painter'

const W = 300
const GAP = 40

/** Draws the card above `corner` and returns its box. */
export function drawModelCard({ paint, opts: { t } }: Drawing, d: Diagram, corner: { x: number; y: number }): Rect {
  const { model, sum, mismatch, counted } = modelView(d)
  const unknown = t('diagrams.unknown')
  const count = (n: number | null | undefined): string | null => (n == null ? null : `${formatCount(n)} (${fmtNum(n)})`)
  const rows: [label: string, value: string | null | undefined][] = [
    [t('diagrams.input_shape'), model.inputShape],
    [t('diagrams.output_shape'), model.outputShape],
  ]
  if (counted) rows.push([t('diagrams.total_params'), count(model.totalParams)])
  if (model.trainableParams !== undefined && model.trainableParams !== model.totalParams) rows.push([t('diagrams.trainable'), count(model.trainableParams)])
  if (sum.written > 0 && (model.totalParams == null || mismatch)) {
    rows.push([t('diagrams.layer_sum'), `${formatCount(sum.total)}${sum.unknown ? ` + ${sum.unknown} ?` : ''}`])
  }
  if (counted || model.flops !== undefined) {
    const flops = model.flops
    rows.push(['FLOPs', flops == null ? null : typeof flops === 'string' ? flops : typeof flops === 'number' ? formatCount(flops) : JSON.stringify(flops)])
  }

  const h = 50 + rows.length * 18 + (mismatch ? 22 : 0)
  const r = box(corner.x, corner.y - h - GAP, W, h)
  const tech = model.tech?.trim() || null
  paint.rect(r, 8, ink('card'), BORDER)
  paint.icon(box(r.x + 10, r.y + 9, 20, 20), (tech && techLogo(tech)) || lucide('layers'), ink('accent'))
  paint.text(r.x + 38, r.y + (model.task ? 6 : 11), W - 48, [t('diagrams.model'), tech].filter(Boolean).join(' · '), { size: 12, weight: 'bold' })
  paint.text(r.x + 38, r.y + 21, W - 48, model.task ?? '', { size: 10.5, ink: 'fg3' })
  paint.line(r.x, r.y + 36, r.x + W, r.y + 36, RULE)
  let y = r.y + 42
  for (const [label, value] of rows) {
    paint.text(r.x + 10, y, 120, label, { size: 11, ink: 'fg3' })
    paint.text(r.x + 130, y, W - 140, value ?? unknown, { size: 10.5, mono: true, ink: value == null ? 'fg3' : 'fg', align: 'right' })
    y += 18
  }
  if (mismatch) paint.text(r.x + 10, y + 4, W - 20, t('diagrams.mismatch'), { size: 10.5, ink: 'warn' })
  return r
}
