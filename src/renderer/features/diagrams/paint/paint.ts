import type { Prim } from '../../../../core/diagrams/scene/types'
import { iconPath, pictureOf } from './icons'
import { type Look, logoColor } from './look'

export type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const WEIGHTS = { normal: 400, medium: 500, bold: 600 } as const
/** Smaller text is no text any more. */
const LEAST_TEXT = 3
/** Icons this small are a dot. */
const LEAST_ICON = 4
const ICON_STROKE = 2

/** Path data as the browser keeps it, made when it is first painted. */
const shapes = new WeakMap<object, Path2D>()
const icons = new Map<string, Path2D>()

function shapeOf(item: Extract<Prim, { kind: 'path' }>): Path2D {
  let shape = shapes.get(item)
  if (!shape) shapes.set(item, (shape = new Path2D(item.d)))
  return shape
}

function paintIcon(ctx: Context, item: Extract<Prim, { kind: 'icon' }>, look: Look): boolean {
  const { r, icon } = item
  if (icon.kind === 'file') {
    const picture = pictureOf(icon.path)
    if (picture) ctx.drawImage(picture, r.x, r.y, r.w, r.h)
    return true
  }
  const path = iconPath(icon)
  if (!path) return path === null
  let shape = icons.get(path.d)
  if (!shape) icons.set(path.d, (shape = new Path2D(path.d)))
  ctx.save()
  ctx.translate(r.x, r.y)
  ctx.scale(r.w / 24, r.h / 24)
  if (path.fill) {
    ctx.fillStyle = icon.kind === 'tech' ? logoColor(icon.color, look) : look.colors[item.paint.ink]
    ctx.fill(shape)
  } else {
    ctx.strokeStyle = look.colors[item.paint.ink]
    ctx.lineWidth = ICON_STROKE
    ctx.setLineDash([])
    ctx.stroke(shape)
  }
  ctx.restore()
  return true
}

/**
 * Paints shapes in diagram units; `zoom` is how large they come out, so that what would be too small to see is left out.
 * False: an icon is still being read, and this has to be painted again.
 */
export function paint(ctx: Context, items: readonly Prim[], look: Look, zoom: number): boolean {
  let whole = true
  let alpha = 1
  const at = (a: number): void => {
    if (a !== alpha) ctx.globalAlpha = alpha = a
  }
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.textBaseline = 'alphabetic'
  for (const item of items) {
    if (item.kind === 'text') {
      if (item.size * zoom < LEAST_TEXT) continue
      at(item.paint.alpha)
      ctx.fillStyle = look.colors[item.paint.ink]
      ctx.font = `${item.italic ? 'italic ' : ''}${WEIGHTS[item.weight]} ${item.size}px ${item.mono ? "'JetBrains Mono', monospace" : 'Geist, system-ui, sans-serif'}`
      ctx.textAlign = item.align
      ctx.fillText(item.text, item.x + item.w * (item.align === 'left' ? 0 : item.align === 'center' ? 0.5 : 1), item.y + item.size * 1.1)
      continue
    }
    if (item.kind === 'icon') {
      if (item.r.w * zoom < LEAST_ICON) continue
      at(item.paint.alpha)
      if (!paintIcon(ctx, item, look)) whole = false
      continue
    }
    const shape = item.kind === 'path' ? shapeOf(item) : null
    if (!shape) {
      const { x, y, w, h } = (item as Extract<Prim, { kind: 'rect' | 'ellipse' }>).r
      ctx.beginPath()
      if (item.kind === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
      else if (item.kind === 'rect' && item.radius * zoom > 1) ctx.roundRect(x, y, w, h, Math.min(item.radius, w / 2, h / 2))
      else ctx.rect(x, y, w, h)
    }
    if (item.fill) {
      at(item.fill.alpha)
      ctx.fillStyle = look.colors[item.fill.ink]
      if (shape) ctx.fill(shape)
      else ctx.fill()
    }
    if (item.stroke) {
      const { paint: ink, width, dash } = item.stroke
      at(ink.alpha)
      ctx.strokeStyle = look.colors[ink.ink]
      // A line keeps a visible width however far out the view is.
      ctx.lineWidth = Math.max(width, 0.6 / zoom)
      ctx.setLineDash(dash && zoom > 0.25 ? (dash as [number, number]) : [])
      if (shape) ctx.stroke(shape)
      else ctx.stroke()
    }
  }
  at(1)
  return whole
}
