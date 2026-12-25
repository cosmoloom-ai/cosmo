/**
 * UML sequence diagrams, drawn from their order: participants left to right in file order, messages top to bottom by `data.order`,
 * activation bars for calls being served, combined fragments (alt / else, opt, loop, par) as labelled boxes, notes to the right.
 */

import { fragmentRuns, splitFragment, type Operand } from '../fragments'
import { Rect } from '../geometry'
import { sortedMessages } from '../graph'
import type { Diagram, Edge, Node } from '../model'
import { nodeSize, TITLE } from '../size'
import { drawHead, type Head } from '../scene/edges'
import { note } from '../scene/flow'
import { typeName, type Opts } from '../scene/options'
import { BORDER, box, dashed, ink, line, lucide, Painter, roundedPath, tint } from '../scene/painter'
import type { NodeBox, Route, Scene } from '../scene/types'
import { truncate, width } from '../text'

const PAD = 40
const HEAD_Y = 20
const HEAD_H = 48
const HEAD_W = 160
/** The first message, and between two; one to itself takes more. */
const TOP = 130
const ROW = 46
const SELF_ROW = 64
const BAR_W = 10
/** Bars of nested calls step to the right. */
const BAR_STEP = 5
/** Room between lifelines and the border of a fragment. */
const FRAGMENT_SIDE = 80
const LABEL = { size: 11 }

interface Message {
  edge: Edge
  /** Its place in the file. */
  index: number
  y: number
}

interface Layout {
  participants: Node[]
  notes: Node[]
  /** Participant id → x of its lifeline. */
  x: Map<string, number>
  column: number
  messages: Message[]
  bottom: number
}

function layout(d: Diagram): Layout {
  const participants = d.nodes.filter((n) => n.type !== 'note')
  const widest = Math.max(0, ...participants.map((n) => width(n.label, TITLE)))
  const column = Math.min(300, Math.max(190, widest + 60))
  const x = new Map(participants.map((n, i) => [n.id, PAD + (i + 0.5) * column]))
  let y = TOP
  const messages = sortedMessages(d).map((index) => {
    const edge = d.edges[index]!
    const message = { edge, index, y }
    y += edge.source === edge.target ? SELF_ROW : ROW
    return message
  })
  return { participants, notes: d.nodes.filter((n) => n.type === 'note'), x, column, messages, bottom: Math.max(y + 10, TOP + 40) }
}

export function buildSequence(d: Diagram, opts: Opts): Scene {
  const paint = new Painter()
  const at = layout(d)
  const boxes = new Map<string, NodeBox>()
  for (const n of at.participants) {
    const x = at.x.get(n.id)!
    paint.line(x, HEAD_Y + HEAD_H + 4, x, at.bottom, dashed(ink('fg4'), 1.2, 6, 5))
    drawParticipant(paint, n, x, opts)
    boxes.set(n.id, { r: box(x - HEAD_W / 2, HEAD_Y, HEAD_W, HEAD_H), frame: false, depth: 0 })
  }
  const bars = activations(at)
  for (const [id, list] of bars) {
    const x = at.x.get(id)
    if (x === undefined) continue
    for (const b of list) paint.rect(box(x + b.level * BAR_STEP - BAR_W / 2, b.from - 4, BAR_W, b.to - b.from + 8), 2, ink('card'), BORDER)
  }
  for (const { operands, messages } of fragmentRuns(at.messages, (m) => m.edge.data.fragment)) if (operands) drawFragment(paint, messages, operands, at)
  const routes = drawMessages(paint, d, at, bars)

  const right = PAD + at.participants.length * at.column + 20
  let y = HEAD_Y
  for (const n of at.notes) {
    const size = nodeSize(n)
    const r = box(right, y, size.w, size.h)
    note({ paint }, n, r)
    boxes.set(n.id, { r, frame: false, depth: 0 })
    y += size.h + 16
  }
  const page = box(0, 0, at.notes.length ? right : right - 20 + PAD, at.bottom + 20)
  const labels = routes.flatMap((r) => (r.label_at ? [Rect.around(r.label_at, r.label_size.w, r.label_size.h)] : []))
  const extent = Rect.bounds([page, ...[...boxes.values()].map((b) => b.r), ...labels])!
  return { items: paint.items, parts: [], boxes, routes, extent }
}

const HEAD_ICONS: Record<string, string> = { database: 'database', queue: 'rows-3', 'external-system': 'globe' }

function drawParticipant(paint: Painter, n: Node, x: number, { t }: Opts): void {
  const left = x - HEAD_W / 2
  if (n.type === 'actor') {
    const pen = line(ink('fg'), 1.6)
    paint.ellipse(box(x - 7, HEAD_Y - 6, 14, 14), ink('bg'), pen)
    paint.line(x, HEAD_Y + 8, x, HEAD_Y + 22, pen)
    paint.line(x - 11, HEAD_Y + 13, x + 11, HEAD_Y + 13, pen)
    paint.polyline([{ x: x - 9, y: HEAD_Y + 33 }, { x, y: HEAD_Y + 22 }, { x: x + 9, y: HEAD_Y + 33 }], pen)
    paint.text(left, HEAD_Y + 35, HEAD_W, n.label, { size: 12.5, weight: 'bold', align: 'center' })
    return
  }
  const icon = HEAD_ICONS[n.type]
  paint.rect(box(left, HEAD_Y, HEAD_W, HEAD_H), 8, ink(n.type === 'external-system' ? 'sunk' : 'card'), BORDER)
  paint.text(left + 10, HEAD_Y + (icon ? 8 : 15), HEAD_W - 20, n.label, { size: 12.5, weight: 'bold', align: 'center' })
  if (!icon) return
  const name = typeName(t, n.type)
  const w = width(name, { size: 10 })
  paint.icon(box(x - w / 2 - 9, HEAD_Y + 27, 12, 12), lucide(icon), ink('fg3'))
  paint.text(x - w / 2 + 6, HEAD_Y + 26, w + 4, name, { size: 10, ink: 'fg3' })
}

interface Bar {
  from: number
  to: number
  level: number
}

/** Bars by participant: a call opens one on its receiver, a reply closes the newest one of its sender. */
function activations({ messages, bottom }: Layout): Map<string, Bar[]> {
  const open = new Map<string, number[]>()
  const bars = new Map<string, Bar[]>()
  const close = (id: string, to: number): void => {
    const stack = open.get(id)
    const from = stack?.pop()
    if (from === undefined) return
    const list = bars.get(id)
    const bar = { from, to, level: stack!.length }
    if (list) list.push(bar)
    else bars.set(id, [bar])
  }
  for (const { edge, y } of messages) {
    const type = edge.data.messageType || 'sync'
    if (type === 'reply') close(edge.source, y)
    else if (edge.source !== edge.target && (type === 'sync' || type === 'create')) {
      const stack = open.get(edge.target)
      if (stack) stack.push(y)
      else open.set(edge.target, [y])
    }
  }
  for (const [id, stack] of open) while (stack.length) close(id, bottom - 14)
  // outer bars below the ones they hold
  for (const list of bars.values()) list.sort((a, b) => a.level - b.level)
  return bars
}

function drawFragment(paint: Painter, messages: readonly Message[], [first, ...others]: readonly Operand<Message>[], { x }: Layout): void {
  const ends = messages.flatMap(({ edge }) => [x.get(edge.source), x.get(edge.target)]).filter((v) => v !== undefined)
  if (!ends.length) return
  const left = Math.min(...ends) - FRAGMENT_SIDE
  const right = Math.max(...ends) + FRAGMENT_SIDE
  const top = messages[0]!.y - 32
  const last = messages.at(-1)!
  const bottom = last.y + (last.edge.source === last.edge.target ? 32 : 20)
  const pen = line(ink('fg3'), 1.2)
  const condition = (at: number, y: number, words: string): void => {
    const w = Math.min(width(words, LABEL), right - at - 12)
    paint.rect(box(at - 3, y, w + 6, 15), 3, ink('bg'))
    paint.text(at, y, w, words, { ...LABEL, ink: 'fg3' })
  }
  paint.rect(box(left, top, right - left, bottom - top), 6, null, pen)
  const { keyword: word, condition: rest } = splitFragment(first!.text)
  const tab = width(word, { ...LABEL, bold: true }) + 18
  const corner = [{ x: left, y: top + 18 }, { x: left + tab, y: top + 18 }, { x: left + tab + 8, y: top + 10 }, { x: left + tab + 8, y: top }]
  paint.polygon([...corner, { x: left, y: top }], ink('sunk'))
  paint.polyline(corner, pen)
  paint.text(left + 6, top + 2, tab, word, { ...LABEL, weight: 'bold', ink: 'fg2' })
  if (rest) condition(left + tab + 16, top + 2, `[${rest}]`)
  for (const part of others) {
    const y = part.messages[0]!.y - 28
    paint.line(left, y, right, y, dashed(ink('fg3'), 1.2, 6, 4))
    const next = splitFragment(part.text)
    condition(left + 8, y + 3, next.condition ? `[${next.condition}]` : next.keyword)
  }
}

function messageText(e: Edge, number: number): string {
  const guard = e.data.guard?.replace(/^[[\]]+|[[\]]+$/g, '')
  return [`${number}.`, e.label, guard && `[${guard}]`, e.data.messageType === 'create' && '«create»'].filter(Boolean).join(' ')
}

function drawMessages(paint: Painter, d: Diagram, { x, column, messages }: Layout, bars: Map<string, Bar[]>): Route[] {
  const routes = d.edges.map((): Route => ({ pts: [], curve: false, label: null, label_at: null, label_size: { w: 0, h: 0 }, src_side: null, tgt_side: null }))
  /** The x of a message's end: the edge of the newest bar there, on the side of the other end. */
  const endX = (id: string, y: number, toRight: boolean): number => {
    const around = (bars.get(id) ?? []).filter((b) => y >= b.from - 4.5 && y <= b.to + 4.5)
    const at = x.get(id)!
    if (!around.length) return at
    return toRight ? at + around.at(-1)!.level * BAR_STEP + BAR_W / 2 : at + around[0]!.level * BAR_STEP - BAR_W / 2
  }
  messages.forEach(({ edge, index, y }, k) => {
    const from = x.get(edge.source)
    const to = x.get(edge.target)
    if (from === undefined || to === undefined) return
    const type = edge.data.messageType || 'sync'
    const pen = type === 'reply' || type === 'create' ? dashed(ink('edge'), 1.4, 6, 4) : line(ink('edge'), 1.4)
    const head: Head = type === 'sync' ? 'filled' : 'open'
    const label = messageText(edge, k + 1)
    const route = routes[index]!
    route.label = label
    if (edge.source === edge.target) {
      const start = endX(edge.source, y, true)
      route.pts = [{ x: start, y: y - 8 }, { x: start + 44, y: y - 8 }, { x: start + 44, y: y + 14 }, { x: start, y: y + 14 }]
      const shown = [...route.pts.slice(0, 3), { x: start + (head === 'filled' ? 8 : 1), y: y + 14 }]
      paint.path(roundedPath(shown, 6), null, pen)
      drawHead(paint, head, route.pts[3]!, { x: -1, y: 0 }, pen)
      const w = Math.min(width(label, { ...LABEL, bold: true }), column - 60)
      paint.text(start + 52, y - 4, w, label, { ...LABEL, weight: 'medium' })
      route.label_at = { x: start + 52 + w / 2, y: y + 4 }
      route.label_size = { w, h: 16 }
      return
    }
    const right = to > from
    const start = endX(edge.source, y, right)
    const end = endX(edge.target, y, !right)
    const dir = right ? 1 : -1
    paint.line(start, y, end - dir * (head === 'filled' ? 8 : 1), y, pen)
    drawHead(paint, head, { x: end, y }, { x: dir, y: 0 }, pen)
    const room = Math.max(60, Math.abs(end - start) - 16)
    const shown = truncate(label, { ...LABEL, bold: true }, room)
    const w = width(shown, { ...LABEL, bold: true })
    const middle = (start + end) / 2
    paint.rect(box(middle - w / 2 - 4, y - 21, w + 8, 16), 3, tint('bg', 0.85))
    paint.text(middle - w / 2, y - 20, w, shown, { ...LABEL, weight: 'medium', align: 'center' })
    route.pts = [{ x: start, y }, { x: end, y }]
    route.label_at = { x: middle, y: y - 13 }
    route.label_size = { w: w + 8, h: 16 }
  })
  return routes
}
