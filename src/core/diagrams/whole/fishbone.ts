/** Ishikawa diagrams: the effect at the head, groups of causes on slanted bones, each cause on a line of its own. */

import { Rect } from '../geometry'
import type { Diagram, Node } from '../model'
import { drawHead } from '../scene/edges'
import type { Opts } from '../scene/options'
import { box, ink, line, tint } from '../scene/painter'
import { seriesInk } from '../scene/series'
import type { Scene } from '../scene/types'
import { width, wrap } from '../text'
import { Page } from './page'

const ROW = 30
/** How far a bone leans over for each unit it is high. */
const LEAN = 0.45
const TITLE = { size: 12.5, bold: true }
const TEXT = { size: 11.5 }

interface Cause {
  n: Node
  /** Below which other cause it stands. */
  depth: number
}

interface Bone {
  group: Node
  causes: Cause[]
  /** The room its words take beside it. */
  wide: number
  high: number
}

export function buildFishbone(d: Diagram, opts: Opts): Scene {
  const page = new Page(d, opts)
  const { paint } = page
  const byId = new Map(d.nodes.map((n) => [n.id, n]))
  const effect = d.nodes.find((n) => n.type === 'effect')
  const into = Map.groupBy(d.edges, (e) => e.target)
  const seen = new Set<string>()
  const below = (id: string, depth: number): Cause[] =>
    (into.get(id) ?? []).flatMap((e) => {
      const n = byId.get(e.source)
      if (!n || n.type !== 'cause' || seen.has(n.id)) return []
      seen.add(n.id)
      return [{ n, depth }, ...below(n.id, depth + 1)]
    })
  // There is one head: a second effect is a bone like the others.
  const groups = d.nodes.filter((n) => n.type === 'cause-group' || (n.type === 'effect' && n !== effect)).map((group) => ({ group, causes: below(group.id, 0) }))
  // A cause that leads to the effect itself is a bone of its own.
  const direct = d.nodes.filter((n) => n.type === 'cause' && !seen.has(n.id) && (into.get(effect?.id ?? '') ?? []).some((e) => e.source === n.id)).map((group) => ({ group, causes: below(group.id, 0) }))
  const lost = d.nodes.filter((n) => n.type === 'cause' && !seen.has(n.id) && !direct.some((b) => b.group === n))
  const bones = [...groups, ...direct, ...lost.map((group) => ({ group, causes: [] as Cause[] }))].map((bone): Bone => ({
    ...bone,
    wide: Math.max(110, ...bone.causes.map(({ n, depth }) => Math.min(240, width(n.label, TEXT)) + depth * 14 + 22)),
    high: Math.max(90, bone.causes.length * ROW + 36),
  }))

  // Pairs from the tail to the head: one bone above, one below.
  let x = 40
  const ends: { bone: Bone; at: number; side: 1 | -1 }[] = []
  for (let i = 0; i < bones.length; i += 2) {
    const pair = bones.slice(i, i + 2)
    x += Math.max(...pair.map((b) => b.wide + b.high * LEAN)) + 26
    pair.forEach((bone, k) => ends.push({ bone, at: x, side: k ? 1 : -1 }))
  }
  const head = x + 50
  const pen = line(ink('fg2'), 2.4)
  paint.line(10, 0, head, 0, pen)
  paint.polyline([{ x: -14, y: -20 }, { x: 10, y: 0 }, { x: -14, y: 20 }], pen)
  drawHead(paint, 'filled', { x: head, y: 0 }, { x: 1, y: 0 }, pen)
  if (effect) {
    const title = wrap(effect.label, { size: 14, bold: true }, 190, 4)
    const r = page.box(effect, box(head, -(title.length * 18 + 28) / 2, 220, title.length * 18 + 28))
    paint.rect(r, 8, ink('card'))
    paint.rect(r, 8, tint('danger', 0.1), line(ink('danger'), 1.6))
    paint.lines(r.x + 15, r.y + 14, 190, title, 18, { size: 14, weight: 'bold', align: 'center' })
  }
  const edgeOf = (id: string): string | undefined => d.edges.find((e) => e.source === id)?.id
  ends.forEach(({ bone: { group, causes, high }, at, side }, i) => {
    const color = seriesInk(i)
    const tip = { x: at - high * LEAN, y: side * high }
    const bonePen = line(ink(color), 2)
    paint.line(tip.x, tip.y, at, 0, bonePen)
    drawHead(paint, 'filled', { x: at, y: side * 1 }, { x: LEAN / Math.hypot(1, LEAN), y: -side / Math.hypot(1, LEAN) }, bonePen)
    const w = Math.min(200, Math.max(80, width(group.label, TITLE) + 28))
    const r = page.box(group, box(tip.x - w / 2, side < 0 ? tip.y - 30 : tip.y, w, 30))
    paint.rect(r, 15, ink('card'))
    paint.rect(r, 15, tint(color, 0.14), line(ink(color), 1.4))
    paint.text(r.x + 10, r.y + 6, w - 20, group.label, { size: TITLE.size, weight: 'bold', align: 'center' })
    const link = edgeOf(group.id)
    if (link) page.route(link, [tip, { x: at, y: 0 }])
    causes.forEach(({ n, depth }, k) => {
      // The first one furthest out, those below it towards the spine.
      const y = side * (high - 26 - k * ROW)
      const end = at - Math.abs(y) * LEAN
      const inset = depth * 14
      const wide = Math.min(240, width(n.label, TEXT)) + 4
      const start = end - wide - 14 - inset
      paint.line(start, y, end - inset * 0.6, y, line(tint(color, depth ? 0.45 : 0.8), 1.2))
      paint.text(start, y - 17, wide, n.label, { size: TEXT.size, ink: depth ? 'fg2' : 'fg' })
      page.box(n, box(start - 4, y - 19, wide + 8, 22))
      const own = edgeOf(n.id)
      if (own) page.route(own, [{ x: start + wide, y }, { x: end - inset * 0.6, y }])
    })
  })
  const drawn = Rect.bounds([box(-14, -30, head + 14, 60), ...[...page.boxes.values()].map((b) => b.r)])!
  return page.done(drawn)
}
