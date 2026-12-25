import fs from 'node:fs'
import path from 'node:path'
import { Rect } from '../../../src/core/diagrams/geometry'
import { ancestors, isContainer, parentMap } from '../../../src/core/diagrams/graph'
import { Kind } from '../../../src/core/diagrams/kinds'
import { Diagram, type Edge, type EdgeData, type Node, type NodeData, type Pos } from '../../../src/core/diagrams/model'
import { build, type Route, type Scene } from '../../../src/core/diagrams/scene'
import { outline } from '../../../src/core/diagrams/scene/nodes'

export const node = (id: string, type: string, data: NodeData = {}, more: Partial<Node> = {}): Node => ({ id, type, label: id, data, ...more })
export const edge = (source: string, target: string, type: string, data: EdgeData = {}, more: Partial<Edge> = {}): Edge => ({ id: `${source}-${target}`, source, target, type, data, ...more })
export const diagram = (kind: string, nodes: Node[], edges: Edge[] = []): Diagram => ({ ...Diagram.default(), kind, nodes, edges })

/** Drawings of real projects: `ux-flow`, `containers`, `data-flow-placed` (whose places someone set by hand). */
export const fixture = (name: string): Diagram => Diagram.from(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, `../../fixtures/diagrams/${name}.json`), 'utf8')))

export const scene = (d: Diagram, fast = false): Scene => build(d, { t: (key) => key, fast })

const NAMES = ['Siparişler', 'Payment service', 'Customer portal', 'Inventory', 'Search index', 'Billing worker', 'Notification hub', 'Gateway', 'Müşteri', 'Shipping']

/** What a node of a type usually holds. */
function filled(type: string, i: number): NodeData {
  switch (type) {
    case 'class':
    case 'interface':
      return { attributes: Array.from({ length: i % 4 }, (_, k) => ({ name: `field${k}`, type: 'string' })), methods: [{ name: 'run', params: 'x: number', returns: 'void' }] }
    case 'enum':
      return { values: ['OPEN', 'PAID', 'SHIPPED'] }
    case 'entity':
      return { columns: Array.from({ length: 2 + (i % 5) }, (_, k) => ({ name: k ? `col_${k}` : 'id', type: k ? 'text' : 'uuid', pk: k === 0 })) }
    case 'screen':
      return { elements: ['Header', 'List', 'Button'].slice(0, 1 + (i % 3)), platform: 'web' }
    case 'layer':
      return { layer: 'nn.Conv2d', params: { in_channels: 3, out_channels: 64 }, outShape: '(64, 32, 32)', paramCount: 9408 }
    case 'part':
      return { part: 'mcu', partNumber: 'STM32F407', pins: ['in', 'out', 'power', 'gnd', 'io'].map((dir, k) => ({ name: `P${k}`, dir })) }
    case 'ip':
      return { ipType: 'module', ports: [{ name: 'p0', dir: 'in' }, { name: 'p1', dir: 'out' }], clockDomain: `clk${i % 2}` }
    case 'state':
      return { entry: 'open()', exit: 'close()' }
    case 'packet':
      return { number: '0x01', fields: ['uint32 no little "number of the message"', 'int8 control -', 'uint8[4] reserved -'] }
    case 'commit':
    case 'release':
      return { branch: NAMES[0] }
    case 'server-unit':
    case 'storage-unit':
      return { units: 2, technology: 'R760' }
    case 'lifeline':
      return { values: ['Busy', 'Idle'], points: ['0 Idle', `${2 + i} Busy`, `${5 + i} Idle`] }
    case 'job':
    case 'task':
      return { duration: 1 + (i % 4), progress: 25 * (i % 5), owner: 'Ada', section: `Phase ${i % 3}` }
    case 'event':
    case 'period':
      return { start: `2027-0${1 + (i % 6)}`, end: `2027-0${3 + (i % 6)}` }
    case 'bars':
    case 'line':
    case 'area':
      return { points: ['Jan 12', `Feb ${15 + i}`, 'Mar 9.5'] }
    case 'slice':
    case 'figure':
      return { value: String(10 + i) }
    case 'instruction':
      return { stages: ['IF', 'ID', 'EX'], cycle: 1 + (i % 3) }
    case 'set':
      return { elements: ['Colour', 'Type'] }
    case 'shared':
      return { sets: ['n0', 'n2'] }
    case 'gateway':
      return { marker: 'parallel' }
    case 'resistor':
      return { value: '10 kΩ', rotation: 90 * (i % 4) }
    default:
      return { technology: 'Node.js' }
  }
}

/** A diagram of a kind with every node and edge type it has; the same one every time. */
export function sample(kind: Kind, boxes = 14, links = 20): Diagram {
  let seed = 7
  const random = (n: number): number => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  const rules = Kind.rules(kind)
  const frames = rules.nodes.filter((type) => isContainer(node('', type)))
  const [frame] = frames
  const types = rules.nodes.filter((type) => !frames.includes(type))
  const nodes = Array.from({ length: boxes }, (_, i) => {
    const type = types[i % types.length]!
    return node(`n${i}`, type, filled(type, i), { label: NAMES[(i * 7) % NAMES.length]!, ...(i % 3 === 0 && { description: 'Keeps what customers asked for and tells others when it changes.' }) })
  })
  const edges: Edge[] = []
  const add = (a: number, b: number): void => {
    if (a === b || edges.some((e) => e.source === `n${a}` && e.target === `n${b}`)) return
    const i = edges.length
    const type = rules.edges[i % rules.edges.length]!
    const data: EdgeData = kind === 'uml-sequence' ? { order: i + 1, messageType: ['sync', 'reply', 'async'][i % 3] } : { sourceCardinality: '1', targetCardinality: '0..*', sourcePin: 'P1', targetPin: 'P0', value: i + 1 }
    edges.push({ ...edge(`n${a}`, `n${b}`, type, data), ...(i % 2 === 0 && { label: ['asks for', 'gönderir', 'publishes changes'][i % 3] }) })
  }
  for (let i = 1; i < boxes && edges.length < links; i++) add(Math.max(0, i - 1 - random(Math.min(i, 12))), i)
  while (edges.length < links) {
    const a = random(boxes)
    const b = Math.min(boxes - 1, a + 1 + random(20))
    if (random(12) === 0) add(b, a)
    else add(a, b)
  }
  if (frame) nodes.push(node('frame', frame, { contains: ['n2', 'n3', 'n4', 'n5'] }), node('inner', frame, { contains: ['n8', 'n9'] }))
  return diagram(kind, nodes, edges)
}

export const labelRect = (r: Route): Rect | null => r.label_at && { x: r.label_at.x - r.label_size.w / 2, y: r.label_at.y - r.label_size.h / 2, ...r.label_size }

const inside = (r: Rect, outer: Rect): boolean => Rect.contains(outer, r.x, r.y) && Rect.contains(outer, Rect.right(r), Rect.bottom(r))

/** Does an upright or level line run through the inside of a box? */
const runsThrough = (a: Pos, b: Pos, r: Rect): boolean => Rect.intersects(Rect.inflate(Rect.spanning(a, b), 0.01), Rect.inflate(r, -0.5))

/** Kinds whose boxes Cosmo places where there is room for them and their lines. */
export const isRouted = (kind: Kind): boolean => !Kind.isWhole(kind) && Kind.layout(kind) !== 'free'

/** Everything that makes a drawing hard to follow, as readable lines. */
export function unreadable(d: Diagram): string[] {
  const { boxes, routes } = scene(d)
  const solid = [...boxes].filter(([, b]) => !b.frame)
  const parents = parentMap(d)
  const out: string[] = []
  solid.forEach(([id, b], i) => {
    for (const [other, o] of solid.slice(i + 1)) if (Rect.intersects(b.r, o.r)) out.push(`${id} covers ${other}`)
    for (const frame of ancestors(parents, id)) if (!inside(b.r, boxes.get(frame)!.r)) out.push(`${id} sticks out of ${frame}`)
  })
  const labels: [string, Rect][] = []
  routes.forEach((r, i) => {
    const e = d.edges[i]!
    const label = labelRect(r)
    if (r.label && !label) out.push(`no place for the label of ${e.id}`)
    if (label) {
      for (const [id, b] of solid) if (Rect.intersects(label, b.r)) out.push(`the label of ${e.id} covers ${id}`)
      for (const [other, o] of labels) if (Rect.intersects(label, o)) out.push(`the label of ${e.id} covers the one of ${other}`)
      labels.push([e.id, label])
    }
    if (r.curve || !r.pts.length) return
    for (let k = 1; k < r.pts.length; k++) {
      const [a, b] = [r.pts[k - 1]!, r.pts[k]!]
      if (Math.abs(a.x - b.x) > 0.01 && Math.abs(a.y - b.y) > 0.01) out.push(`${e.id} runs askew`)
      for (const [id, box] of solid) if (id !== e.source && id !== e.target && runsThrough(a, b, box.r)) out.push(`${e.id} runs through ${id}`)
    }
    if (Kind.isHardware(Diagram.kind(d))) return
    for (const [end, id] of [[r.pts[0]!, e.source], [r.pts.at(-1)!, e.target]] as const) {
      const box = boxes.get(id)!.r
      const isInside = Rect.contains(Rect.inflate(box, -0.5), end.x, end.y)
      if (!Rect.contains(Rect.inflate(box, 0.5), end.x, end.y) || (isInside && outline(Diagram.node(d, id)!) === 'rect')) out.push(`${e.id} ends beside ${id}`)
    }
  })
  return out
}
