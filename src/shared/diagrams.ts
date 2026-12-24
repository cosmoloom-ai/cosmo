import type { Diagram } from '../core/diagrams/model'

/** A diagram file by its workspace and its path from the workspace's root. */
export interface DiagramRef {
  root: string
  key: string
}

/** A diagram as the gallery lists it. */
export interface DiagramInfo {
  key: string
  title: string
  kind: string
  boxes: number
  links: number
  /** How many things break the rules of its kind. */
  faults: number
  version: string
  /** Unix seconds. */
  changed: number
  /** An agent changed it, and the user has not looked at that yet. */
  news: boolean
  /** Why the file cannot be read; everything above is then empty. */
  error: string | null
}

/** A diagram with the version of the file it was read from: a save names it, so nobody's change is written over. */
export interface DiagramFile {
  diagram: Diagram
  version: string
}

/** `changed`: nothing was written, because the file holds something else by now (null: it is gone). */
export type SaveResult = { key: string; version: string } | { changed: DiagramFile | null }

/** What the user wants an agent to know about a place in a diagram. */
export interface DiagramNote {
  id: string
  /** The node or edge it is on; null: the diagram. */
  on: string | null
  text: string
  /** Unix seconds: when an agent got it. */
  sent: number | null
}

/** An imported pack of a cloud vendor's icons. */
export interface IconPack {
  provider: string
  name: string
  icons: number
}

/** An icon of a pack that a new box can take. */
export interface PackIcon {
  provider: string
  name: string
  icon: string
  /** The picture, as a `data:` URL. */
  url: string
}
