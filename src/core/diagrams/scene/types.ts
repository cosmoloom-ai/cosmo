/**
 * A drawing as a display list in diagram units: rectangles, paths, text and icons whose colours are theme tokens. The canvas paints it
 * at any zoom and the SVG export writes the same list, so the picture and the file look alike.
 */

import type { Rect, Side } from '../geometry'
import type { Pos, Size } from '../model'

/** Colours by theme token. */
export type Ink =
  | 'fg'
  | 'fg2'
  | 'fg3'
  | 'fg4'
  | 'bg'
  | 'card'
  | 'sunk'
  | 'line'
  | 'line_strong'
  | 'accent'
  | 'accent_text'
  | 'ok'
  | 'warn'
  | 'danger'
  | 'blue'
  | 'orange'
  | 'violet'
  | 'rose'
  /** Edges and arrow heads. */
  | 'edge'
  /** Sticky notes. */
  | 'note'
  /** Things of one kind beside each other: see `series`. */
  | 's1'
  | 's2'
  | 's3'
  | 's4'
  | 's5'
  | 's6'
  | 's7'
  | 's8'

export interface Paint {
  ink: Ink
  alpha: number
}

export interface Stroke {
  paint: Paint
  width: number
  dash: readonly [number, number] | null
}

export type Weight = 'normal' | 'medium' | 'bold'
export type Align = 'left' | 'center' | 'right'

export type Icon =
  /** A Lucide icon by file name (`cpu`). */
  | { kind: 'lucide'; name: string }
  /** A bundled technology logo and its brand colour (`#4169e1`). */
  | { kind: 'tech'; slug: string; color: string }
  /** An icon of an imported vendor pack (SVG or PNG file). */
  | { kind: 'file'; path: string }

export interface Shape {
  fill: Paint | null
  stroke: Stroke | null
}

export type Prim =
  | ({ kind: 'rect'; r: Rect; radius: number } & Shape)
  | ({ kind: 'ellipse'; r: Rect } & Shape)
  /** `d` is SVG path data (also what `Path2D` takes). */
  | ({ kind: 'path'; d: string } & Shape)
  /** One line of text; `x`, `y` is the top left of its line box, `w` the room it is aligned in. */
  | { kind: 'text'; x: number; y: number; w: number; text: string; size: number; weight: Weight; mono: boolean; italic: boolean; paint: Paint; align: Align }
  | { kind: 'icon'; r: Rect; icon: Icon; paint: Paint }

/** The path of an edge as drawn. */
export interface Route {
  /** A polyline, or for a curve the cubic Bézier [start, control, control, end]; empty when an end is missing. */
  pts: Pos[]
  curve: boolean
  label: string | null
  /** Centre and size of the label. */
  label_at: Pos | null
  label_size: Size
  src_side: Side | null
  tgt_side: Side | null
}

export interface NodeBox {
  r: Rect
  frame: boolean
  /** How many frames are around it. */
  depth: number
}

/** Which run of `items` draws what: a box or an edge in its layers, by its id. */
export interface Part {
  of: string
  what: 'frame' | 'line' | 'label' | 'box' | 'ends' | 'model'
  from: number
  to: number
}

/** The display list plus what hit testing and the overlays need. */
export interface Scene {
  items: Prim[]
  /** In the order of `items`, covering all of them; empty for a sequence diagram, which is drawn as a whole. */
  parts: Part[]
  /** Drawn boxes by node id, frames included. */
  boxes: Map<string, NodeBox>
  /** One route per edge (same order as the diagram's edges). */
  routes: Route[]
  extent: Rect
}
