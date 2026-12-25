/** How each type of box looks: its outline, its colour and its icon. A type without a form has a drawing of its own in `scene/`. */

import type { Rect } from './geometry'
import type { Node } from './model'
import type { Ink } from './scene/types'
import { SYMBOLS, type Symbol } from './symbols'

/** The outline of a box with words in it. */
export type Form =
  | 'card'
  | 'round'
  | 'pill'
  | 'ellipse'
  | 'hexagon'
  | 'parallelogram'
  | 'trapezoid'
  /** A wave below. */
  | 'document'
  /** A second line at both sides. */
  | 'bars'
  | 'delay'
  | 'cloud'
  | 'chevron'
  /** Pointed at the right. */
  | 'tag'
  | 'triangle'
  /** A roof like saw teeth. */
  | 'factory'
  | 'ribbon'
  /** Seen from above a corner. */
  | 'cube'
  | 'drum'
  /** «what it is», its name, and rows. */
  | 'sheet'

export interface Look {
  /** Lucide icon, in lists and on the box when it has a `glyph`. */
  icon: string
  form?: Form
  /** The icon stands above the words. */
  glyph?: true
  /** The type is written below the name. */
  named?: true
  /** Tints the box. */
  ink?: Ink
  /** Its width, or the least and the most one: then it is as wide as its name. */
  w?: number | readonly [least: number, most: number]
  /** The least height. */
  h?: number
  /** The keyword of a sheet. */
  keyword?: string
  /** Where the name of a symbol stands; below when nothing is said. */
  words?: 'inside' | 'none'
}

const device = (icon: string, ink?: Ink): Look => ({ icon, form: 'card', glyph: true, named: true, w: 170, h: 92, ink })
const gate: Look = { icon: 'binary' }
const part: Look = { icon: 'zap' }
const plant: Look = { icon: 'factory' }
const furniture = (icon: string): Look => ({ icon, words: 'none' })

export const LOOKS: Readonly<Record<string, Look>> = {
  // ---- software
  person: { icon: 'user-round' }, user: { icon: 'user-round' }, actor: { icon: 'user-round' }, system: { icon: 'box' }, participant: { icon: 'box' }, 'external-system': { icon: 'globe' }, 'external-entity': { icon: 'globe' },
  container: { icon: 'container' }, component: { icon: 'component' }, database: { icon: 'database' }, datastore: { icon: 'database' }, queue: { icon: 'rows-3' }, class: { icon: 'braces' }, interface: { icon: 'circle-dashed' },
  enum: { icon: 'list-checks' }, package: { icon: 'package' }, entity: { icon: 'table-2' }, screen: { icon: 'monitor' }, client: { icon: 'monitor' }, action: { icon: 'circle-play' }, note: { icon: 'message-square' }, node: { icon: 'server' },
  artifact: { icon: 'file' }, 'api-gateway': { icon: 'waypoints' }, service: { icon: 'cog' }, process: { icon: 'cog' }, broker: { icon: 'radio' }, layer: { icon: 'layers' }, block: { icon: 'boxes' }, part: { icon: 'cpu' }, ip: { icon: 'grid-3x3' },
  zone: { icon: 'square-dashed' }, 'trust-boundary': { icon: 'shield-check' }, state: { icon: 'circle-dot' }, initial: { icon: 'circle-dot' }, final: { icon: 'circle-stop' }, usecase: { icon: 'circle' }, start: { icon: 'circle-play' }, end: { icon: 'circle-stop' },
  decision: { icon: 'diamond' }, choice: { icon: 'diamond' }, merge: { icon: 'diamond' }, diamond: { icon: 'diamond' }, fork: { icon: 'split' }, join: { icon: 'merge' }, box: { icon: 'square' }, rounded: { icon: 'rectangle-horizontal' }, ellipse: { icon: 'circle' },
  text: { icon: 'type' },
  module: { icon: 'file-code', form: 'card', glyph: true, w: 180, h: 70, ink: 'accent' },
  library: { icon: 'library', form: 'card', glyph: true, named: true, w: 180, h: 70, ink: 'violet' },
  threat: { icon: 'shield-exclamation-point', form: 'card', glyph: true, ink: 'danger', w: 200 },
  mitigation: { icon: 'shield-check', form: 'card', glyph: true, ink: 'ok', w: 200 },
  commit: { icon: 'git-commit-horizontal' },
  branch: { icon: 'git-branch', form: 'pill', w: [90, 180], h: 34 },
  release: { icon: 'tag', form: 'tag', ink: 'ok', w: [80, 160], h: 34 },

  // ---- cloud and network
  'iso-service': { icon: 'cloud-cog', form: 'cube', w: 170, h: 130, ink: 'orange' }, 'iso-server': { icon: 'server', form: 'cube', w: 170, h: 130, ink: 'blue' }, 'iso-database': { icon: 'database', form: 'drum', w: 170, h: 130, ink: 'violet' },
  'iso-storage': { icon: 'hard-drive', form: 'drum', w: 170, h: 130, ink: 'ok' }, 'iso-user': { icon: 'users', form: 'cube', w: 170, h: 130, ink: 'fg3' },
  server: device('server', 'blue'), router: device('router', 'accent'), 'network-switch': device('ethernet-port', 'accent'), firewall: device('shield', 'danger'), internet: { ...device('globe'), form: 'cloud', w: 190 },
  'access-point': device('wifi', 'accent'), 'load-balancer': device('split', 'accent'), workstation: device('monitor'), laptop: device('laptop'), phone: device('smartphone'), printer: device('printer'), 'ip-camera': device('cctv'),
  nas: device('hard-drive', 'violet'), 'smart-device': device('house-plug', 'ok'), device: device('microchip', 'blue'), sensor: device('thermometer', 'ok'), actuator: device('settings-2', 'orange'), 'edge-gateway': device('router', 'accent'),
  endpoint: device('ethernet-port', 'accent'), packet: { icon: 'binary' },
  rack: { icon: 'server' }, 'server-unit': { icon: 'server' }, 'switch-unit': { icon: 'ethernet-port' }, 'patch-panel': { icon: 'cable' }, 'storage-unit': { icon: 'hard-drive' }, 'firewall-unit': { icon: 'shield' },
  ups: { icon: 'battery-full' }, pdu: { icon: 'plug' }, shelf: { icon: 'minus' }, 'blank-panel': { icon: 'rectangle-horizontal' },

  // ---- UML and SysML
  role: { icon: 'box', form: 'card', w: 180, h: 60 }, structure: { icon: 'square-stack' }, port: { icon: 'square' },
  stereotype: { icon: 'stamp', form: 'sheet', keyword: 'stereotype', w: 200 }, metaclass: { icon: 'braces', form: 'sheet', keyword: 'metaclass', w: 200 },
  'sysml-block': { icon: 'box', form: 'sheet', keyword: 'block', w: 220 }, requirement: { icon: 'clipboard-list', form: 'sheet', keyword: 'requirement', w: 240, ink: 'blue' }, constraint: { icon: 'sigma', form: 'sheet', keyword: 'constraint', w: 220, ink: 'orange' },
  'test-case': { icon: 'badge-check', form: 'sheet', keyword: 'testCase', w: 220, ink: 'ok' },
  object: { icon: 'box' }, lifeline: { icon: 'activity' },

  // ---- flows and processes
  step: { icon: 'square', form: 'card', w: 180, h: 64 }, 'input-output': { icon: 'move-diagonal', form: 'parallelogram', ink: 'blue', w: 200, h: 64 }, document: { icon: 'file-text', form: 'document', w: 180, h: 70 },
  subprocess: { icon: 'columns-3', form: 'bars', w: 200, h: 64 }, manual: { icon: 'hammer', form: 'trapezoid', w: 200, h: 64 }, delay: { icon: 'hourglass', form: 'delay', ink: 'warn', w: 180, h: 64 }, connector: { icon: 'circle-equal' },
  lane: { icon: 'rows-3' }, task: { icon: 'square-check', form: 'round', w: 180, h: 72 }, 'call-activity': { icon: 'square-stack', form: 'round', w: 180, h: 72 },
  'start-event': { icon: 'circle-play' }, 'intermediate-event': { icon: 'circle-dot' }, 'end-event': { icon: 'circle-stop' }, gateway: { icon: 'diamond' }, 'data-object': { icon: 'file' }, 'choreography-task': { icon: 'messages-square' },
  'epc-function': { icon: 'rectangle-horizontal', form: 'round', ink: 'ok', w: 190, h: 64 }, 'epc-event': { icon: 'hexagon', form: 'hexagon', ink: 'rose', w: 210, h: 64 }, organisation: { icon: 'users', form: 'ellipse', ink: 'warn', w: 190, h: 64 },
  information: { icon: 'file-text', form: 'card', ink: 'blue', w: 180, h: 60 },
  'production-step': { icon: 'factory', form: 'sheet', w: 190 }, inventory: { icon: 'triangle' }, supplier: { icon: 'factory', form: 'factory', w: 170, h: 90 }, customer: { icon: 'factory', form: 'factory', w: 170, h: 90, ink: 'accent' },
  shipment: { icon: 'truck', form: 'card', glyph: true, w: 160 }, control: { icon: 'sliders-horizontal', form: 'card', glyph: true, ink: 'warn', w: 190, h: 76 },
  tank: plant, pump: plant, valve: plant, 'control-valve': plant, 'heat-exchanger': plant, reactor: plant, 'distillation-column': plant, compressor: plant, filter: plant, mixer: plant, instrument: { icon: 'gauge' },
  risk: { icon: 'triangle-alert', form: 'card', ink: 'danger', w: 190, h: 60 }, outcome: { icon: 'target', form: 'pill', ink: 'warn', w: 190, h: 52 },

  // ---- hardware
  processor: device('cpu', 'blue'), core: device('cpu', 'accent'), cache: device('database-zap', 'violet'), memory: device('memory-stick', 'violet'), interconnect: { icon: 'arrow-left-right', form: 'card', ink: 'warn', w: 440, h: 40 },
  accelerator: device('zap', 'orange'), controller: device('sliders-horizontal'), peripheral: device('usb'), 'power-supply': device('plug', 'danger'), 'clock-source': device('clock', 'warn'), transceiver: device('radio-tower', 'accent'), display: device('monitor'),
  'plug-connector': device('cable'),
  and: gate, or: gate, not: gate, nand: gate, nor: gate, xor: gate, xnor: gate, buffer: gate, 'flip-flop': gate, mux: gate, alu: gate, adder: gate, comparator: gate, register: gate,
  input: { icon: 'step-forward', form: 'tag', ink: 'ok', w: [80, 180], h: 32 }, output: { icon: 'step-forward', form: 'tag', ink: 'accent', w: [80, 180], h: 32 },
  'logic-block': { icon: 'cloud', form: 'cloud', w: 180, h: 80 }, fsm: { icon: 'refresh-cw', form: 'ellipse', glyph: true, ink: 'warn', w: 190, h: 90 },
  'pipeline-stage': { icon: 'chevrons-right', form: 'chevron', ink: 'accent', w: 200, h: 76 }, instruction: { icon: 'list-checks' },
  resistor: part, capacitor: part, inductor: part, diode: part, led: part, transistor: part, mosfet: part, 'op-amp': part, 'voltage-source': part, 'current-source': part, battery: part, ground: { ...part, words: 'none' }, switch: part, fuse: part, lamp: part,
  motor: part, crystal: part, chip: device('microchip', 'blue'),

  // ---- planning and business
  card: { icon: 'ticket' }, column: { icon: 'columns-3' }, story: { icon: 'ticket' }, activity: { icon: 'activity' }, 'user-step': { icon: 'step-forward' }, section: { icon: 'square' }, entry: { icon: 'square-check' },
  job: { icon: 'chart-gantt' }, milestone: { icon: 'milestone' }, 'pert-task': { icon: 'table-2' }, event: { icon: 'flag' }, period: { icon: 'calendar-range' }, duty: { icon: 'square-check' },
  position: { icon: 'circle-user', form: 'card', glyph: true, w: 180, h: 84 }, team: { icon: 'users', form: 'card', glyph: true, ink: 'accent', w: 180, h: 84 }, vacancy: { icon: 'circle-dashed', form: 'card', glyph: true, w: 180, h: 84 },

  // ---- trees and maps
  topic: { icon: 'lightbulb', form: 'pill', ink: 'accent', w: [130, 260], h: 52 }, idea: { icon: 'lightbulb', form: 'round', w: [80, 220], h: 38 }, concept: { icon: 'lightbulb', form: 'round', w: [100, 220], h: 44 }, item: { icon: 'square', form: 'card', w: [90, 220], h: 40 },
  phrase: { icon: 'type', form: 'round', w: [52, 160], h: 34, ink: 'accent' }, word: { icon: 'quote', form: 'card', w: [52, 160], h: 34 },
  effect: { icon: 'fish' }, 'cause-group': { icon: 'tag' }, cause: { icon: 'arrow-right' },

  // ---- charts and pictures
  bars: { icon: 'chart-column' }, line: { icon: 'chart-line' }, area: { icon: 'chart-area' }, slice: { icon: 'chart-pie' }, set: { icon: 'circle' }, shared: { icon: 'blend' }, stage: { icon: 'waves' },
  figure: { icon: 'percent' }, heading: { icon: 'heading' }, medallion: { icon: 'badge' }, chevron: { icon: 'chevrons-right', form: 'chevron', ink: 'accent', w: 210, h: 76 }, ribbon: { icon: 'flag', form: 'ribbon', ink: 'rose', w: 260, h: 52 },
  hexagon: { icon: 'hexagon', form: 'hexagon', w: 210, h: 72 }, triangle: { icon: 'triangle', form: 'triangle', w: 190, h: 120 }, parallelogram: { icon: 'move-diagonal', form: 'parallelogram', w: 210, h: 72 }, cloud: { icon: 'cloud', form: 'cloud', w: 210, h: 100 },

  // ---- screens and flats
  'browser-window': { icon: 'app-window' }, 'phone-screen': { icon: 'smartphone' }, button: { icon: 'rectangle-horizontal' }, 'text-field': { icon: 'text-cursor-input' }, dropdown: { icon: 'list' }, checkbox: { icon: 'square-check' }, toggle: { icon: 'toggle-right' },
  image: { icon: 'image' }, 'item-list': { icon: 'list' }, 'nav-bar': { icon: 'navigation' }, panel: { icon: 'square' },
  room: { icon: 'square' }, wall: furniture('minus'), door: furniture('door-open'), window: furniture('app-window'), staircase: furniture('spline'), desk: furniture('monitor'), table: { icon: 'utensils', words: 'inside' }, chair: furniture('armchair'), sofa: furniture('sofa'),
  bed: furniture('bed'), wardrobe: furniture('archive'), kitchen: furniture('refrigerator'), toilet: furniture('toilet'), washbasin: furniture('droplets'), bathtub: furniture('bath'), plant: furniture('leaf'),
  atom: { icon: 'atom' },
}

export const lookOf = (type: string): Look | null => (Object.hasOwn(LOOKS, type) ? LOOKS[type]! : null)
export const symbolOf = (type: string): Symbol | null => (Object.hasOwn(SYMBOLS, type) ? SYMBOLS[type]! : null)

/** Boxes that are drawn at the size they are given, however small. */
const EXACT = new Set(['wall', 'door', 'window', 'staircase', 'desk', 'table', 'chair', 'sofa', 'bed', 'wardrobe', 'kitchen', 'toilet', 'washbasin', 'bathtub', 'plant', 'image', 'button', 'text-field', 'dropdown', 'item-list', 'nav-bar', 'panel'])
export const isExact = (type: string): boolean => EXACT.has(type)

/** The body of a cube or a drum: its words stand below it. */
const SOLID = { w: 104, h: 88 }
export const isSolid = (type: string): boolean => ['cube', 'drum'].includes(lookOf(type)?.form ?? '')
export const bodyOf = (r: Rect): Rect => ({ x: r.x + (r.w - SOLID.w) / 2, y: r.y + 2, ...SOLID })

/** A box without what its body shows already. */
export const wordsOf = (n: Node): Node => (isSolid(n.type) ? { ...n, data: { ...n.data, tech: undefined, provider: undefined, mlRole: undefined } } : n)

/** Room between a form and its words: at each side, above and below. */
export function insetsOf(form: Form | undefined, w: number): { side: number; top: number; bottom: number } {
  switch (form) {
    case 'pill':
    case 'tag':
      return { side: 8, top: 0, bottom: 0 }
    case 'ellipse':
      return { side: w * 0.13, top: 8, bottom: 8 }
    case 'hexagon':
    case 'parallelogram':
    case 'trapezoid':
    case 'chevron':
    case 'ribbon':
      return { side: 20, top: 0, bottom: 0 }
    case 'bars':
      return { side: 10, top: 0, bottom: 0 }
    case 'delay':
      return { side: 14, top: 0, bottom: 0 }
    case 'document':
      return { side: 0, top: 0, bottom: 12 }
    case 'cloud':
      return { side: 24, top: 18, bottom: 12 }
    case 'triangle':
      return { side: w * 0.24, top: 56, bottom: 0 }
    case 'factory':
      return { side: 0, top: 24, bottom: 0 }
    case 'cube':
    case 'drum':
      return { side: 0, top: SOLID.h - 4, bottom: 0 }
    default:
      return { side: 0, top: 0, bottom: 0 }
  }
}
