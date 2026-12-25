import type { Kind } from '../kinds'
import type { Diagram, Node } from '../model'
import type { Painter } from './painter'

/** How a drawing is made. */
export interface Opts {
  /** The user's language: an i18n key → its text. */
  t: (key: string) => string
  /** Plain routes only: while something is dragged. */
  fast?: boolean
  /** File of an imported vendor pack's icon for a node, when one matches. */
  packIcon?: (n: Node) => string | null
}

/** What the drawing functions share. */
export interface Drawing {
  paint: Painter
  kind: Kind
  opts: Opts
  d: Diagram
  /** What was found out about the whole diagram: see `once`. */
  known: Map<unknown, unknown>
}

/** Something about the whole diagram that many boxes ask for, found out once in a drawing. */
export function once<T>({ d, known }: Drawing, find: (d: Diagram) => T): T {
  if (!known.has(find)) known.set(find, find(d))
  return known.get(find) as T
}

/** The text of a key, or `fallback` when the language files have none. */
export function textOr(t: Opts['t'], key: string, fallback: string): string {
  const text = t(key)
  return text === key ? fallback : text
}

/** A node type as the user reads it. */
export const typeName = (t: Opts['t'], type: string): string => textOr(t, `dnode.${type}`, type.replaceAll('-', ' '))
