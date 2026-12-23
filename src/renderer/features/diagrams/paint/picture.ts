import { Rect } from '../../../../core/diagrams/geometry'
import type { Icon, Prim } from '../../../../core/diagrams/scene/types'
import { loadIcons } from './icons'
import type { Look } from './look'
import { type Context, paint } from './paint'

const MARGIN = 24
/** A small drawing is not blown up beyond this. */
const MOST = 1.1

export const iconsOf = (items: readonly Prim[]): Icon[] => items.flatMap((item) => (item.kind === 'icon' ? item.icon : []))

/** Paints a whole drawing into the middle of a canvas; `scale` is the canvas's pixels per point. */
export async function paintPicture(ctx: Context, items: readonly Prim[], extent: Rect, look: Look, scale: number): Promise<void> {
  await loadIcons(iconsOf(items))
  const area = Rect.inflate(extent, MARGIN)
  const { width, height } = ctx.canvas
  const zoom = Math.min(width / area.w, height / area.h, MOST * scale)
  ctx.translate((width - area.w * zoom) / 2 - area.x * zoom, (height - area.h * zoom) / 2 - area.y * zoom)
  ctx.scale(zoom, zoom)
  paint(ctx, items, look, zoom)
}
