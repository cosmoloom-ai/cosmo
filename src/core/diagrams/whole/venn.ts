/** Venn diagrams: what sets have for themselves and what they share. */

import type { Diagram, Node, Pos } from '../model'
import type { Opts } from '../scene/options'
import { box, ink, line, tint } from '../scene/painter'
import { seriesInk } from '../scene/series'
import type { Scene } from '../scene/types'
import { width, wrap } from '../text'
import { Page } from './page'

/** An ellipse turned by `turn`. */
interface Oval extends Pos {
  rx: number
  ry: number
  turn: number
}

const R = 170

/** Up to three circles; four as ellipses, for only those have every field; more in a ring, where neighbours overlap. */
function ovals(count: number): Oval[] {
  if (count < 2) return [{ x: 0, y: 0, rx: R, ry: R, turn: 0 }]
  if (count === 2) return [-1, 1].map((side) => ({ x: side * 105, y: 0, rx: R, ry: R, turn: 0 }))
  if (count === 4) {
    const turn = Math.PI / 4
    return [{ x: -95, y: 35, rx: 235, ry: 135, turn }, { x: -10, y: -40, rx: 235, ry: 135, turn }, { x: 10, y: -40, rx: 235, ry: 135, turn: -turn }, { x: 95, y: 35, rx: 235, ry: 135, turn: -turn }]
  }
  const away = count === 3 ? 115 : (R * 0.8) / Math.sin(Math.PI / count)
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * 2 * Math.PI - Math.PI / 2
    return { x: Math.cos(angle) * away, y: Math.sin(angle) * away, rx: R, ry: R, turn: 0 }
  })
}

/** How far inside an oval a point is: below 0 outside, 1 in the middle. */
function depth({ x, y, rx, ry, turn }: Oval, p: Pos): number {
  const [dx, dy] = [p.x - x, p.y - y]
  const [a, b] = [dx * Math.cos(turn) + dy * Math.sin(turn), -dx * Math.sin(turn) + dy * Math.cos(turn)]
  return 1 - Math.hypot(a / rx, b / ry)
}

function path({ x, y, rx, ry, turn }: Oval): string {
  const at = (side: number): string => `${x + side * rx * Math.cos(turn)} ${y + side * rx * Math.sin(turn)}`
  const angle = (turn * 180) / Math.PI
  return `M${at(-1)}A${rx} ${ry} ${angle} 1 0 ${at(1)}A${rx} ${ry} ${angle} 1 0 ${at(-1)}Z`
}

export function buildVenn(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const { paint } = page
  const sets = d.nodes.filter((n) => n.type === 'set')
  const shapes = ovals(sets.length)
  if (!sets.length) return page.done()
  const reach = Math.max(...shapes.map((o) => Math.max(Math.abs(o.x), Math.abs(o.y)) + Math.max(o.rx, o.ry)))
  /** For each field, by the sets it is in: the point furthest from every border. */
  const best = new Map<string, { p: Pos; room: number }>()
  for (let x = -reach; x <= reach; x += 6) {
    for (let y = -reach; y <= reach; y += 6) {
      const depths = shapes.map((o) => depth(o, { x, y }))
      const key = depths.flatMap((v, i) => (v > 0 ? [i] : [])).join()
      if (!key) continue
      const room = Math.min(...depths.map(Math.abs))
      if (room > (best.get(key)?.room ?? 0)) best.set(key, { p: { x, y }, room })
    }
  }
  shapes.forEach((o, i) => paint.path(path(o), tint(seriesInk(i), 0.2), line(ink(seriesInk(i)), 1.6)))
  const words = (n: Node, { p, room }: { p: Pos; room: number }, isSet: boolean): void => {
    const w = Math.max(70, Math.min(170, room * 330))
    const title = wrap(n.label, { size: isSet ? 13.5 : 11.5, bold: true }, w, 2)
    const rows = (n.data.elements ?? []).slice(0, 6)
    const h = title.length * 17 + rows.length * 15
    const y = paint.lines(p.x - w / 2, p.y - h / 2, w, title, 17, { size: isSet ? 13.5 : 11.5, weight: 'bold', align: 'center' })
    paint.lines(p.x - w / 2, y, w, rows, 15, { size: 11, ink: 'fg2', align: 'center' })
    page.box(n, box(p.x - w / 2 - 4, p.y - h / 2 - 3, w + 8, h + 6))
  }
  sets.forEach((n, i) => {
    const field = best.get(String(i))
    if (field) words(n, field, true)
  })
  let below = reach + 20
  const taken = new Set<string>()
  for (const n of d.nodes.filter((one) => one.type === 'shared')) {
    const wanted = (n.data.sets ?? []).map((name) => sets.findIndex((s) => s.id === name || s.label === name))
    const key = (wanted.length ? [...new Set(wanted)].sort((a, b) => a - b) : sets.map((_, i) => i)).join()
    const field = best.get(key)
    if (field && !taken.has(key)) words(n, field, false)
    else {
      // Sets that do not touch here share it all the same.
      const text = `${n.label}: ${wanted.map((i) => sets[i]?.label ?? '?').join(' ∩ ')}`
      const w = width(text, { size: 11.5 }) + 4
      paint.text(-w / 2, below, w, text, { size: 11.5, ink: 'fg2', align: 'center' })
      page.box(n, box(-w / 2 - 4, below - 3, w + 8, 21))
      below += 24
    }
    taken.add(key)
  }
  return page.done(...shapes.map((o) => {
    const [w, h] = [Math.hypot(o.rx * Math.cos(o.turn), o.ry * Math.sin(o.turn)), Math.hypot(o.rx * Math.sin(o.turn), o.ry * Math.cos(o.turn))]
    return box(o.x - w, o.y - h, 2 * w, 2 * h)
  }))
}
