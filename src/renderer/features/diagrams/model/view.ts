import { Rect } from '../../../../core/diagrams/geometry'
import type { Pos, Size } from '../../../../core/diagrams/model'

/** Where the drawing is on the canvas: a point of it is at `point * zoom + (x, y)`, in points of the screen. */
export interface View {
  x: number
  y: number
  zoom: number
}

/** Room at the edges of the canvas that panels take. */
export interface Room {
  left: number
  top: number
  right: number
  bottom: number
}

export const LEAST_ZOOM = 0.08
export const MOST_ZOOM = 4
const MOST_FIT = 1.5
/** One notch of a wheel, one press of + or −. */
export const ZOOM_STEP = 1.2

const clampZoom = (zoom: number): number => Math.min(MOST_ZOOM, Math.max(LEAST_ZOOM, zoom))

export const toWorld = (view: View, p: Pos): Pos => ({ x: (p.x - view.x) / view.zoom, y: (p.y - view.y) / view.zoom })
export const toScreen = (view: View, p: Pos): Pos => ({ x: p.x * view.zoom + view.x, y: p.y * view.zoom + view.y })
export const rectToScreen = (view: View, r: Rect): Rect => ({ ...toScreen(view, r), w: r.w * view.zoom, h: r.h * view.zoom })

/** Another zoom, with the point under `at` (on the screen) staying where it is. */
export function zoomAt(view: View, at: Pos, zoom: number): View {
  const next = clampZoom(zoom)
  const ratio = next / view.zoom
  return { x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio, zoom: next }
}

/** All of `area` in the middle of what the panels leave free. */
export function fitView(area: Rect, size: Size, room: Room, most = MOST_FIT): View {
  const w = Math.max(80, size.w - room.left - room.right)
  const h = Math.max(80, size.h - room.top - room.bottom)
  const zoom = clampZoom(Math.min(most, w / Math.max(1, area.w), h / Math.max(1, area.h)))
  const c = Rect.center(area)
  return { x: room.left + w / 2 - c.x * zoom, y: room.top + h / 2 - c.y * zoom, zoom }
}

/** The least move that brings `area` into the free part of the canvas; the same view when it is there. */
export function reveal(view: View, area: Rect, size: Size, room: Room): View {
  const r = rectToScreen(view, area)
  const shift = (from: number, length: number, start: number, end: number): number => (length > end - start || from < start ? start - from : Math.min(0, end - from - length))
  const dx = shift(r.x, r.w, room.left, size.w - room.right)
  const dy = shift(r.y, r.h, room.top, size.h - room.bottom)
  return dx || dy ? { ...view, x: view.x + dx, y: view.y + dy } : view
}

/** What a turn of the wheel or a movement on a trackpad asks for. */
export type WheelMove = { zoom: number } | { dx: number; dy: number }

interface WheelLike {
  deltaX: number
  deltaY: number
  deltaMode: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  wheelDeltaY?: number
}

/** Whether an event is a notch of a mouse's wheel: a trackpad sends whole pixels, often to both sides. */
export function isNotch({ deltaX, deltaY, deltaMode, wheelDeltaY = 0 }: WheelLike, mac: boolean): boolean {
  if (!deltaY || deltaX) return false
  if (deltaMode === 1) return true
  // macOS makes a wheel's notches faster or slower: fractions of its 40 pixels.
  if (mac) return !Number.isInteger(deltaY)
  return wheelDeltaY !== 0 && wheelDeltaY % 120 === 0
}

/** A wheel zooms, a trackpad moves the view and pinches; with Ctrl or Cmd both zoom, with Shift a wheel moves sideways. */
export function wheelMove(event: WheelLike, notch: boolean): WheelMove {
  const zooms = event.ctrlKey || event.metaKey || (notch && !event.shiftKey)
  if (zooms) return { zoom: notch ? ZOOM_STEP ** -Math.sign(event.deltaY) : Math.exp(-event.deltaY * 0.01) }
  const lines = event.deltaMode === 1 ? 40 : 1
  const [dx, dy] = event.shiftKey && !event.deltaX ? [event.deltaY, 0] : [event.deltaX, event.deltaY]
  return { dx: -dx * lines, dy: -dy * lines }
}
