/** Which drawing each node type has. */

import type { Rect } from '../geometry'
import type { Node } from '../model'
import type { Outline } from '../route'
import { lookOf, symbolOf } from '../shapes'
import { shapeOf } from '../size'
import { atom, boardCardBox, choreographyTask, connector, figure, heading, instruction, instrument, medallion, objectBox, packet, pertTask, rackUnit, widget } from './boards'
import { broker, card, cardWithIcon, database, deploymentNode, externalSystem, gateway, packageBox, person, queue } from './cards'
import { actor, bar, caption, datastore, diamond, externalEntity, final, initial, note, process, state, terminal, usecase } from './flow'
import type { Drawing } from './options'
import { FORM_OUTLINES, formBox, symbolShape } from './shapes'
import { classBox, entityBox, layerCard, pinCard, screenBox } from './tables'

type Draw = (drawing: Drawing, n: Node, r: Rect) => void

const same = (types: readonly string[], draw: Draw): Record<string, Draw> => Object.fromEntries(types.map((type) => [type, draw]))

const DRAW: Record<string, Draw> = {
  ...same(['card', 'story', 'user-step', 'entry'], boardCardBox),
  ...same(['server-unit', 'switch-unit', 'patch-panel', 'storage-unit', 'firewall-unit', 'ups', 'pdu', 'shelf', 'blank-panel'], rackUnit),
  ...same(['button', 'text-field', 'dropdown', 'checkbox', 'toggle', 'image', 'item-list', 'nav-bar', 'panel'], widget),
  packet,
  connector,
  instrument,
  object: objectBox,
  'choreography-task': choreographyTask,
  'pert-task': pertTask,
  instruction,
  figure,
  heading,
  medallion,
  atom,
  layer: layerCard,
  block: layerCard,
  part: pinCard,
  ip: pinCard,
  class: classBox,
  interface: classBox,
  enum: classBox,
  entity: entityBox,
  screen: screenBox,
  initial,
  final,
  fork: bar,
  join: bar,
  merge: diamond,
  choice: diamond,
  decision: diamond,
  usecase,
  start: terminal,
  end: terminal,
  state,
  note,
  actor,
  person,
  database,
  queue,
  node: deploymentNode,
  artifact: cardWithIcon(() => 'file'),
  component: cardWithIcon(() => 'component'),
  client: cardWithIcon((n) => (n.data.platform === 'mobile' ? 'smartphone' : 'monitor')),
  'external-system': externalSystem,
  process,
  datastore,
  'external-entity': externalEntity,
  'api-gateway': gateway,
  broker,
  text: caption,
  package: packageBox,
}

const drawingOf = (type: string): Draw => DRAW[shapeOf(type)] ?? (symbolOf(type) ? symbolShape : lookOf(type)?.form ? formBox : card)

export const drawNode: Draw = (drawing, n, r) => drawingOf(n.type)(drawing, n, r)

const OUTLINES: Record<string, Outline> = {
  merge: 'diamond',
  choice: 'diamond',
  decision: 'diamond',
  initial: 'ellipse',
  final: 'ellipse',
  usecase: 'ellipse',
  process: 'ellipse',
  start: 'pill',
  end: 'pill',
  'api-gateway': 'hexagon',
  actor: 'figure',
  ...Object.fromEntries(['connector', 'instrument', 'medallion', 'start-event', 'intermediate-event', 'end-event', 'commit', 'adder', 'comparator', 'pump', 'compressor', 'heat-exchanger'].map((type) => [type, 'ellipse'])),
  gateway: 'diamond',
  milestone: 'diamond',
}

/** The outline a node is drawn with, where edges meet it. */
export function outline(n: Node): Outline {
  if (n.type === 'atom') return n.label.trim() ? 'ellipse' : 'rect'
  const form = lookOf(n.type)?.form
  return OUTLINES[shapeOf(n.type)] ?? (symbolOf(n.type) ? 'symbol' : ((form && FORM_OUTLINES[form]) ?? 'rect'))
}
