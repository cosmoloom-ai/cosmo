/** Diagrams drawn as a whole from what their boxes and lines say: nobody gives a bar of a chart its place. */

import type { Kind } from '../kinds'
import { Diagram } from '../model'
import type { Opts } from '../scene/options'
import type { Scene } from '../scene/types'
import { buildChart } from './chart'
import { buildFishbone } from './fishbone'
import { buildGantt } from './gantt'
import { buildRaci } from './raci'
import { buildSankey } from './sankey'
import { buildSequence } from './sequence'
import { buildTimeline } from './timeline'
import { buildTiming } from './timing'
import { buildVenn } from './venn'

const WHOLE: Partial<Record<Kind, (d: Diagram, opts: Opts) => Scene>> = {
  'uml-sequence': buildSequence,
  'uml-timing': buildTiming,
  gantt: buildGantt,
  timeline: buildTimeline,
  raci: buildRaci,
  sankey: buildSankey,
  chart: buildChart,
  venn: buildVenn,
  fishbone: buildFishbone,
}

export const buildWhole = (d: Diagram, opts: Opts): Scene | null => WHOLE[Diagram.kind(d)]?.(d, opts) ?? null
