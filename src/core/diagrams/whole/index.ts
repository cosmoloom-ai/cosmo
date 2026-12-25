/** Diagrams drawn as a whole from what their boxes and lines say: nobody gives a message its place. */

import type { Kind } from '../kinds'
import { Diagram } from '../model'
import type { Opts } from '../scene/options'
import type { Scene } from '../scene/types'
import { buildSequence } from './sequence'
import { buildTiming } from './timing'

const WHOLE: Partial<Record<Kind, (d: Diagram, opts: Opts) => Scene>> = {
  'uml-sequence': buildSequence,
  'uml-timing': buildTiming,
}

export const buildWhole = (d: Diagram, opts: Opts): Scene | null => WHOLE[Diagram.kind(d)]?.(d, opts) ?? null
