import type { Pos } from '../../../../core/diagrams/model'
import { Rect } from '../../../../core/diagrams/geometry'
import type { Route } from '../../../../core/diagrams/scene/types'
import { roundedPath, curvePath } from '../../../../core/diagrams/scene/painter'
import type { Guide } from '../model/snap'
import { rectToScreen, toScreen, type View } from '../model/view'
import type { Look } from './look'
import type { Context } from './paint'

/** What is shown over a drawing while someone works on it, in diagram units. */
export interface Overlay {
  /** Boxes that are selected, and lines. */
  boxes: readonly Rect[]
  routes: readonly Route[]
  /** The box whose corners and sides can be pulled. */
  resize: Rect | null
  /** Where a new line can be pulled from. */
  sockets: readonly Pos[]
  /** Both ends of the selected line, to pull them elsewhere. */
  ends: readonly Pos[]
  /** What is under the pointer. */
  hover: Rect | null
  /** The box or frame that takes what is being dragged. */
  target: Rect | null
  guides: readonly Guide[]
  marquee: Rect | null
  /** A line that is being pulled. */
  link: { from: Pos; to: Pos } | null
  /** Something new that is being dragged in. */
  ghost: Rect | null
  /** Boxes that somebody else just changed, and how much of the mark is left (0 to 1). */
  flash: { rects: readonly Rect[]; left: number } | null
  notes: readonly { at: Pos; label: string; sent: boolean }[]
}

export const NOTHING_OVER: Overlay = { boxes: [], routes: [], resize: null, sockets: [], ends: [], hover: null, target: null, guides: [], marquee: null, link: null, ghost: null, flash: null, notes: [] }

/** Half the side of a handle; the pointer catches it from further away. */
const HANDLE = 4
const NOTE = 9
/** Beyond this many boxes one frame around all says it as well. */
const MOST_FRAMES = 400

/** The eight places a box is pulled at. */
export const handlesOf = ({ x, y, w, h }: Rect): Pos[] => [
  { x, y }, { x: x + w / 2, y }, { x: x + w, y }, { x: x + w, y: y + h / 2 }, { x: x + w, y: y + h }, { x: x + w / 2, y: y + h }, { x, y: y + h }, { x, y: y + h / 2 }
]

/** Lines are pulled from this far outside a box, in points of the screen. */
const SOCKET_AWAY = 14
export const socketsOf = ({ x, y, w, h }: Rect, zoom: number): Pos[] => {
  const by = SOCKET_AWAY / zoom
  return [{ x: x + w / 2, y: y - by }, { x: x + w + by, y: y + h / 2 }, { x: x + w / 2, y: y + h + by }, { x: x - by, y: y + h / 2 }]
}

/** A line around all but a label, which stays to be read. */
function around(ctx: Context, { pts, label, label_at: at, label_size: { w, h } }: Route): void {
  if (!label || !at) return
  const area = Rect.inflate(Rect.bounds(pts.map((p) => ({ ...p, w: 0, h: 0 }))) ?? { x: 0, y: 0, w: 0, h: 0 }, w + h)
  const hole = new Path2D()
  hole.rect(area.x, area.y, area.w, area.h)
  hole.rect(at.x - w / 2, at.y - h / 2, w, h)
  ctx.clip(hole, 'evenodd')
}

export function paintOver(ctx: Context, view: View, look: Look, over: Overlay): void {
  const c = look.colors
  const outline = (r: Rect, color: string, width: number, by: number, dash: number[] = []): void => {
    const s = rectToScreen(view, r)
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.setLineDash(dash)
    ctx.beginPath()
    ctx.roundRect(s.x - by, s.y - by, s.w + 2 * by, s.h + 2 * by, 8 * Math.min(1, view.zoom) + by)
    ctx.stroke()
  }
  const dot = (p: Pos, radius: number, fill: string, edge: string): void => {
    const s = toScreen(view, p)
    ctx.beginPath()
    ctx.arc(s.x, s.y, radius, 0, Math.PI * 2)
    ctx.fillStyle = fill
    ctx.fill()
    ctx.lineWidth = 1.5
    ctx.strokeStyle = edge
    ctx.stroke()
  }

  if (over.flash && over.flash.left > 0) {
    ctx.globalAlpha = Math.min(1, over.flash.left * 2)
    for (const r of over.flash.rects) outline(r, c.blue, 2, 4)
    ctx.globalAlpha = 1
  }
  if (over.hover) outline(over.hover, c.fg4, 1, 2)
  if (over.target) outline(over.target, c.fg, 2, 3, [6, 4])
  for (const r of over.boxes.slice(0, MOST_FRAMES)) outline(r, c.fg, 1.5, 3)
  if (over.routes.length) {
    ctx.save()
    ctx.translate(view.x, view.y)
    ctx.scale(view.zoom, view.zoom)
    ctx.setLineDash([])
    ctx.strokeStyle = c.fg
    ctx.lineWidth = 2.4 / Math.min(1, view.zoom)
    for (const route of over.routes) {
      if (route.pts.length < 2) continue
      ctx.save()
      around(ctx, route)
      ctx.stroke(new Path2D(route.curve ? curvePath(route.pts) : roundedPath(route.pts, 7)))
      ctx.restore()
    }
    ctx.restore()
  }
  ctx.setLineDash([])
  if (over.resize) {
    for (const p of handlesOf(over.resize)) {
      const s = toScreen(view, p)
      ctx.beginPath()
      ctx.roundRect(s.x - HANDLE, s.y - HANDLE, 2 * HANDLE, 2 * HANDLE, 2)
      ctx.fillStyle = c.bg
      ctx.fill()
      ctx.lineWidth = 1.5
      ctx.strokeStyle = c.fg
      ctx.stroke()
    }
  }
  for (const p of over.sockets) dot(p, HANDLE, c.bg, c.fg)
  for (const p of over.ends) dot(p, HANDLE + 1, c.bg, c.fg)
  ctx.lineWidth = 1
  ctx.strokeStyle = c.rose
  for (const { from, to } of over.guides) {
    const [a, b] = [toScreen(view, from), toScreen(view, to)]
    ctx.beginPath()
    ctx.moveTo(Math.round(a.x) + 0.5, Math.round(a.y) + 0.5)
    ctx.lineTo(Math.round(b.x) + 0.5, Math.round(b.y) + 0.5)
    ctx.stroke()
  }
  if (over.link) {
    const [a, b] = [toScreen(view, over.link.from), toScreen(view, over.link.to)]
    ctx.strokeStyle = c.fg
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
    dot(over.link.to, 3, c.fg, c.fg)
  }
  if (over.ghost) outline(over.ghost, c.fg3, 1.5, 0, [5, 4])
  if (over.marquee) {
    const s = rectToScreen(view, over.marquee)
    ctx.globalAlpha = 0.07
    ctx.fillStyle = c.fg
    ctx.fillRect(s.x, s.y, s.w, s.h)
    ctx.globalAlpha = 1
    ctx.lineWidth = 1
    ctx.strokeStyle = c.fg3
    ctx.strokeRect(Math.round(s.x) + 0.5, Math.round(s.y) + 0.5, Math.round(s.w), Math.round(s.h))
  }
  ctx.font = '600 11px Geist, system-ui, sans-serif'
  ctx.textAlign = 'center'
  for (const { at, label, sent } of over.notes) {
    dot(at, NOTE, sent ? c.card : c.fg, sent ? c.fg4 : c.bg)
    const s = toScreen(view, at)
    ctx.fillStyle = sent ? c.fg3 : c.bg
    ctx.fillText(label, s.x, s.y + 4)
  }
}
