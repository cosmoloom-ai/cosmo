/** Who does what: duties in rows, positions in columns, and in each field the letter of what the position is for the duty. */

import type { Diagram } from '../model'
import { textOr, type Opts } from '../scene/options'
import { BORDER, box, ink, RULE, tint } from '../scene/painter'
import type { Ink, Scene } from '../scene/types'
import { width, wrap } from '../text'
import { Page } from './page'

const ROLES: readonly (readonly [type: string, color: Ink])[] = [['responsible', 's1'], ['accountable', 's2'], ['consulted', 's3'], ['informed', 's7']]
const ROW = 40

export function buildRaci(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const { paint } = page
  const [duties, positions] = [d.nodes.filter((n) => n.type === 'duty'), d.nodes.filter((n) => n.type === 'position')]
  if (!duties.length && !positions.length) return page.done()
  const first = Math.min(320, Math.max(170, ...duties.map((n) => width(n.label, { size: 12 }) + 28)))
  const column = Math.min(160, Math.max(92, ...positions.map((n) => Math.min(width(n.label, { size: 12, bold: true }), 140) + 20)))
  const heads = positions.map((n) => wrap(n.label, { size: 12, bold: true }, column - 16, 2))
  const head = 22 + 16 * Math.max(1, ...heads.map((l) => l.length))
  const [w, h] = [first + positions.length * column, head + duties.length * ROW]
  paint.rect(box(0, 0, w, h), 8, ink('card'), BORDER)
  paint.rect(box(0, 0, w, head), 8, ink('sunk'))
  positions.forEach((n, i) => {
    const x = first + i * column
    paint.lines(x + 8, 11 + ((head - 22) - heads[i]!.length * 16) / 2, column - 16, heads[i]!, 16, { size: 12, weight: 'bold', align: 'center' })
    paint.line(x, 0, x, h, RULE)
    page.box(n, box(x, 0, column, head))
  })
  duties.forEach((n, i) => {
    const y = head + i * ROW
    paint.line(0, y, w, y, i ? RULE : BORDER)
    paint.text(14, y + 12, first - 24, n.label, { size: 12, weight: 'medium' })
    page.box(n, box(0, y, first, ROW))
  })
  const cells = Map.groupBy(d.edges, (e) => {
    const [a, b] = [e.source, e.target]
    const [row, at] = duties.some((n) => n.id === a) ? [a, b] : [b, a]
    return `${duties.findIndex((n) => n.id === row)} ${positions.findIndex((n) => n.id === at)}`
  })
  for (const [key, edges] of cells) {
    const [row, at] = key.split(' ').map(Number) as [number, number]
    if (row < 0 || at < 0) continue
    const y = head + (row + 0.5) * ROW
    let x = first + (at + 0.5) * column - ((edges.length - 1) * 28) / 2
    for (const e of edges) {
      const [type, color] = ROLES.find(([name]) => name === e.type) ?? ROLES[0]!
      paint.rect(box(x - 12, y - 12, 24, 24), 6, tint(color, 0.18))
      paint.text(x - 12, y - 9, 24, type[0]!.toUpperCase(), { size: 13, weight: 'bold', align: 'center' })
      paint.rect(box(x - 12, y + 9, 24, 3), 1.5, ink(color))
      page.route(e.id, [{ x: x - 10, y }, { x: x + 10, y }])
      x += 28
    }
  }
  let x = 0
  for (const [type, color] of ROLES) {
    const text = `${type[0]!.toUpperCase()}  ${textOr(opts.t, `dedge.${type}`, type)}`
    const wide = width(text, { size: 11 }) + 2
    paint.rect(box(x, h + 17, 10, 10), 3, ink(color))
    paint.text(x + 16, h + 14, wide, text, { size: 11, ink: 'fg2' })
    x += wide + 34
  }
  return page.done(box(0, 0, Math.max(w, x - 18), h + 32))
}
