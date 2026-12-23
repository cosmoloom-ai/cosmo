/** Which drawing each node type has. */

import type { Rect } from '../geometry'
import type { Node } from '../model'
import type { Outline } from '../route'
import { shapeOf } from '../size'
import { broker, card, cardWithIcon, database, deploymentNode, externalSystem, gateway, packageBox, person, queue } from './cards'
import { actor, bar, caption, datastore, diamond, externalEntity, final, initial, note, process, state, terminal, usecase } from './flow'
import type { Drawing } from './options'
import { classBox, entityBox, layerCard, pinCard, screenBox } from './tables'

type Draw = (drawing: Drawing, n: Node, r: Rect) => void

const DRAW: Record<string, Draw> = {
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

export const drawNode: Draw = (drawing, n, r) => (DRAW[shapeOf(n.type)] ?? card)(drawing, n, r)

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
}

/** The outline a node is drawn with, where edges meet it. */
export const outline = (n: Node): Outline => OUTLINES[shapeOf(n.type)] ?? 'rect'
