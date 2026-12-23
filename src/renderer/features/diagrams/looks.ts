import type { Kind } from '../../../core/diagrams/kinds'
import type { IconName } from '../../kit/icon'

const KINDS: Record<Kind, IconName> = {
  'high-level': 'cloud', 'c4-context': 'globe', 'c4-container': 'container', 'c4-component': 'boxes', microservice: 'hexagon', dataflow: 'waypoints', 'uml-class': 'braces', 'uml-package': 'package',
  'uml-component': 'component', 'uml-deployment': 'server', 'uml-usecase': 'user-round', 'uml-sequence': 'arrow-right-left', 'uml-activity': 'workflow', 'uml-state': 'circle-dot', erd: 'table-2',
  'nn-architecture': 'brain-circuit', 'hw-schematic': 'circuit-board', 'fpga-block': 'microchip', 'ux-flow': 'mouse-pointer-click', freeform: 'pen-tool'
}
export const kindIcon = (kind: string): IconName => KINDS[kind as Kind] ?? 'shapes'

const TYPES: Record<string, IconName> = {
  person: 'user-round', user: 'user-round', actor: 'user-round', system: 'box', participant: 'box', 'external-system': 'globe', 'external-entity': 'globe', container: 'container', component: 'component',
  database: 'database', datastore: 'database', queue: 'rows-3', class: 'braces', interface: 'circle-dashed', enum: 'list-ordered', package: 'package', entity: 'table-2', screen: 'monitor', client: 'monitor',
  action: 'play', note: 'sticky-note', node: 'server', artifact: 'file-box', 'api-gateway': 'router', service: 'cog', process: 'cog', broker: 'radio', layer: 'layers', block: 'boxes', part: 'cpu', ip: 'grid-3x3',
  zone: 'frame', 'trust-boundary': 'shield-check', state: 'circle-dot', initial: 'circle-dot', final: 'circle-dot', usecase: 'circle', start: 'circle', end: 'circle', decision: 'diamond', choice: 'diamond', merge: 'diamond',
  diamond: 'diamond', fork: 'minus', join: 'minus', box: 'square', rounded: 'rectangle-horizontal', ellipse: 'circle', text: 'type'
}
export const typeIcon = (type: string): IconName => TYPES[type] ?? 'box'
