/** Builds a display list. */

import type { Rect } from '../geometry'
import type { Pos } from '../model'
import { truncate } from '../text'
import type { Align, Icon, Ink, Paint, Prim, Stroke, Weight } from './types'

export const ink = (name: Ink): Paint => ({ ink: name, alpha: 1 })
export const tint = (name: Ink, alpha: number): Paint => ({ ink: name, alpha })
export const line = (paint: Paint, width: number): Stroke => ({ paint, width, dash: null })
export const dashed = (paint: Paint, width: number, on: number, off: number): Stroke => ({ paint, width, dash: [on, off] })

export const box = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h })
export const lucide = (name: string): Icon => ({ kind: 'lucide', name })

/** The border of most boxes, and the lines inside them. */
export const BORDER = line(ink('line_strong'), 1)
export const RULE = line(ink('line'), 1)

export interface TextStyle {
  size: number
  weight?: Weight
  mono?: boolean
  italic?: boolean
  ink?: Ink
  align?: Align
}

const num = (v: number): string => String(Math.round(v * 100) / 100)
const at = (p: Pos): string => `${num(p.x)} ${num(p.y)}`

/** Path data through the points. */
const polyPath = (pts: readonly Pos[], closed: boolean): string => `M${pts.map(at).join('L')}${closed ? 'Z' : ''}`

export const curvePath = ([a, b, c, d]: readonly Pos[]): string => `M${at(a!)}C${at(b!)} ${at(c!)} ${at(d!)}`

/** Path data through the points with rounded corners. */
export function roundedPath(pts: readonly Pos[], radius: number): string {
  let d = `M${at(pts[0]!)}`
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i]!
    const next = pts[i + 1]
    if (!next) return `${d}L${at(p)}`
    const before = pts[i - 1]!
    const back = Math.hypot(p.x - before.x, p.y - before.y)
    const ahead = Math.hypot(next.x - p.x, next.y - p.y)
    const r = Math.min(radius, back / 2, ahead / 2)
    if (r < 0.5) {
      d += `L${at(p)}`
      continue
    }
    const from = { x: p.x - ((p.x - before.x) / back) * r, y: p.y - ((p.y - before.y) / back) * r }
    const to = { x: p.x + ((next.x - p.x) / ahead) * r, y: p.y + ((next.y - p.y) / ahead) * r }
    d += `L${at(from)}Q${at(p)} ${at(to)}`
  }
  return d
}

export class Painter {
  readonly items: Prim[] = []

  rect(r: Rect, radius: number, fill: Paint | null, stroke: Stroke | null = null): void {
    this.shape({ kind: 'rect', r, radius }, fill, stroke)
  }

  ellipse(r: Rect, fill: Paint | null, stroke: Stroke | null = null): void {
    this.shape({ kind: 'ellipse', r }, fill, stroke)
  }

  path(d: string, fill: Paint | null, stroke: Stroke | null = null): void {
    this.shape({ kind: 'path', d }, fill, stroke)
  }

  polygon(pts: readonly Pos[], fill: Paint | null, stroke: Stroke | null = null): void {
    this.path(polyPath(pts, true), fill, stroke)
  }

  polyline(pts: readonly Pos[], stroke: Stroke): void {
    this.path(polyPath(pts, false), null, stroke)
  }

  line(x1: number, y1: number, x2: number, y2: number, stroke: Stroke): void {
    this.polyline([{ x: x1, y: y1 }, { x: x2, y: y2 }], stroke)
  }

  /** One line of text, cut to `w`; `y` is the top of its line. */
  text(x: number, y: number, w: number, text: string, style: TextStyle): void {
    if (!text) return
    const { size, weight = 'normal', mono = false, italic = false, align = 'left' } = style
    const shown = truncate(text, { size, mono, bold: weight !== 'normal' }, w)
    this.items.push({ kind: 'text', x, y, w, text: shown, size, weight, mono, italic, paint: ink(style.ink ?? 'fg'), align })
  }

  /** Lines of text below each other; returns where the next one goes. */
  lines(x: number, y: number, w: number, lines: readonly string[], lineHeight: number, style: TextStyle): number {
    for (const l of lines) {
      this.text(x, y, w, l, style)
      y += lineHeight
    }
    return y
  }

  icon(r: Rect, icon: Icon, paint: Paint): void {
    this.items.push({ kind: 'icon', r, icon, paint })
  }

  private shape(shape: { kind: 'rect'; r: Rect; radius: number } | { kind: 'ellipse'; r: Rect } | { kind: 'path'; d: string }, fill: Paint | null, stroke: Stroke | null): void {
    // the grid of the canvas must not show through a tinted box
    if (fill && fill.ink === 'accent' && fill.alpha < 1) this.items.push({ ...shape, fill: ink('card'), stroke: null })
    this.items.push({ ...shape, fill, stroke })
  }
}
