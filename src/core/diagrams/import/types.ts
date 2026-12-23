import type { Diagram } from '../model'

/** Something an importer could not read; the app words it (`diagrams.warn_<code>`). */
export interface Warning {
  code: string
  /** How many. */
  n: number | null
  /** What it is about. */
  name: string | null
}

export const warning = (code: string, n: number | null = null, name: string | null = null): Warning => ({ code, n, name })

/** Words the importers need, in the user's language. */
export interface Labels {
  inputs: string
  outputs: string
  /** The device on a bus that the source does not name. */
  unknown_device: (bus: string) => string
}

/** What a parser makes of a source. */
export interface Draft {
  diagram: Diagram
  /** The design, module, board or MCU. */
  name: string
  /** Parts, blocks or layers. */
  items: number
  /** Nets or connections. */
  links: number
  /** Passive parts left out of the drawing. */
  omitted: number
  warnings: Warning[]
}
