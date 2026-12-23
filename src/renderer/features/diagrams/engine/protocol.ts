import type { Diagram } from '../../../../core/diagrams/model'
import type { ArrangeMode } from '../../../../core/diagrams/layout'
import type { Look } from '../paint/look'
import type { Drawn } from './drawn'

/** What the worker does for the window: everything that takes longer than a frame may. */
export interface Tasks {
  /** Tells the texts a drawing has in the user's language. */
  texts: { ask: Record<string, string>; answer: null }
  draw: { ask: { diagram: Diagram; icons: Record<string, string> }; answer: Drawn }
  /** A diagram from a file with a place for everything, so that it can be read. */
  view: { ask: Diagram; answer: [Diagram, ArrangeMode] }
  /** The same with places only for what has none: nothing else moves. */
  place: { ask: Diagram; answer: Diagram }
  /** All of it laid out anew. */
  arrange: { ask: Diagram; answer: Diagram }
  /** A diagram from Mermaid text; null when it is another notation. */
  mermaid: { ask: string; answer: Diagram | null }
  /** A small picture. */
  thumbnail: { ask: { diagram: Diagram; look: Look; w: number; h: number; scale: number }; answer: ImageBitmap | null }
}
export type TaskName = keyof Tasks

export interface Question {
  id: number
  task: TaskName
  ask: unknown
}
export type Reply = { id: number; answer: unknown } | { id: number; error: string }
