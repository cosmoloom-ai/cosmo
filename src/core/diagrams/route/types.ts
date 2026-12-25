import type { Rect, Side } from '../geometry'
import type { Lines } from '../kinds'
import type { Pos } from '../model'

/** The outline a box is drawn with, for the point where an edge meets it. */
export type Outline =
  | 'rect'
  | 'diamond'
  | 'ellipse'
  /** A rectangle with fully rounded ends. */
  | 'pill'
  /** Left and right sides pointed. */
  | 'hexagon'
  | 'parallelogram'
  | 'trapezoid'
  | 'chevron'
  | 'ribbon'
  | 'tag'
  | 'triangle'
  | 'factory'
  | 'document'
  /** A stick figure in the middle, its name below. */
  | 'figure'
  /** Something in the box, with its name below: lines meet its `core`. */
  | 'symbol'

export interface RouteBox {
  id: string
  r: Rect
  /** Edges cross frames, and go around everything else. */
  frame: boolean
  outline: Outline
  /** Where in the box its symbol is. */
  core?: Rect
  /** Every line meets this side. */
  only?: Side
}

/** An end fixed to a pin: the side it sticks out of and its tip. */
export interface PinEnd {
  side: Side
  at: Pos
}

/** What the router needs to know about an edge. */
export interface EdgeSpec {
  source: string
  target: string
  src_pin: PinEnd | null
  tgt_pin: PinEnd | null
  /** A curve beside the boxes (a model's shortcuts), bulging to this side. */
  curve: 'l' | 'r' | null
  label: string | null
  /** Leaves through the bottom whenever the target is lower (a model's main path). */
  downward: boolean
  /** How the lines of the drawing run; at right angles when there is no such way. */
  way?: Lines | null
}

/** One end of an edge: where it meets its box, and through which side. */
export interface End {
  at: Pos
  side: Side
}
