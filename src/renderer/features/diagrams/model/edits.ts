/** Changes to a diagram. Each works on a copy its caller made (`editor.change`), and leaves the rest of it alone. */

import { Rect } from '../../../../core/diagrams/geometry'
import { ancestors, isContainer, membersOf, parentMap, renumber } from '../../../../core/diagrams/graph'
import { uniqueId } from '../../../../core/diagrams/ids'
import { Kind } from '../../../../core/diagrams/kinds'
import { boxOf } from '../../../../core/diagrams/layout/frames'
import { Diagram, type Edge, type Node, type NodeData, type Pos } from '../../../../core/diagrams/model'
import { frameLook, isResizable, seedData } from '../../../../core/diagrams/size'
import { t, textOr } from '../../../lib/i18n'
import { GRID_STEP } from './snap'

/** Between a box and a new one beside it. */
const GAP = 40

const onGrid = (v: number): number => Math.round(v / GRID_STEP) * GRID_STEP
const nodesOf = (d: Diagram, ids: Iterable<string>): Node[] => {
  const wanted = new Set(ids)
  return d.nodes.filter((n) => wanted.has(n.id))
}

/** A node type's name; its id where the language files have none. */
export const typeName = (type: string): string => textOr(`dnode.${type}`, type)

/** The next free place near `at` for a box of this size, so that a new one never hides another. */
export function freePlace(d: Diagram, at: Pos, size: { w: number; h: number }): Pos {
  const taken = d.nodes.filter((n) => n.position && !isContainer(n)).map((n) => Rect.inflate(boxOf(n), GRID_STEP))
  const isFree = (p: Pos): boolean => !taken.some((r) => Rect.intersects(r, { ...p, ...size }))
  const start = { x: onGrid(at.x), y: onGrid(at.y) }
  if (isFree(start)) return start
  for (let ring = 1; ring < 24; ring++) {
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const p = { x: onGrid(start.x + (dx * ring * (size.w + GAP)) / 2), y: onGrid(start.y + (dy * ring * (size.h + GAP)) / 2) }
      if (isFree(p)) return p
    }
  }
  return start
}

/** Adds a box with its middle at `at`; `beside`: moves it aside when something is there. Returns its id. */
export function addNode(d: Diagram, type: string, at: Pos, { label, data, beside = false }: { label?: string; data?: NodeData; beside?: boolean } = {}): string {
  const free = d.kind === 'freeform'
  const node: Node = { id: uniqueId(label || type, Diagram.takenIds(d)), type, label: label ?? (free ? typeName(type) : t('diagrams.new_node', { type: typeName(type) })), data: {} }
  seedData(node)
  Object.assign(node.data, data)
  if (type === 'process') node.data.number = String(d.nodes.filter((n) => n.type === 'process').length + 1)
  if (type === 'datastore') node.data.number = `D${d.nodes.filter((n) => n.type === 'datastore').length + 1}`
  if (isContainer(node)) node.data.size ??= { ...frameLook(type).empty }
  if (!Kind.isWhole(Diagram.kind(d))) {
    const { w, h } = boxOf(node)
    const corner = { x: at.x - w / 2, y: at.y - h / 2 }
    node.position = beside && !isContainer(node) ? freePlace(d, corner, { w, h }) : { x: onGrid(corner.x), y: onGrid(corner.y) }
  }
  // Frames lie below what is in them.
  if (isContainer(node)) d.nodes.unshift(node)
  else d.nodes.push(node)
  settleInFrames(d, [node.id])
  return node.id
}

/** Whether a line may lead from one box to the other. */
export const canConnect = (d: Diagram, source: string, target: string): boolean => source !== target || d.kind === 'uml-sequence' || d.kind === 'uml-state'

/** Adds a line and returns its id; null when it may not be. */
export function connect(d: Diagram, source: string, target: string, pins: { source?: string; target?: string } = {}): string | null {
  if (!canConnect(d, source, target) || !Diagram.node(d, source) || !Diagram.node(d, target)) return null
  const edge: Edge = { id: uniqueId(`${source}-${target}`, Diagram.takenIds(d)), source, target, type: Kind.rules(Diagram.kind(d)).edges[0]!, data: {} }
  if (pins.source) edge.data.sourcePin = pins.source
  if (pins.target) edge.data.targetPin = pins.target
  if (d.kind === 'uml-sequence') {
    edge.label = t('diagrams.default_message')
    Object.assign(edge.data, { order: d.edges.length + 1, messageType: 'sync' })
  }
  d.edges.push(edge)
  if (d.kind === 'uml-sequence') renumber(d)
  return edge.id
}

/** Leads one end of a line to another box. */
export function reconnect(d: Diagram, id: string, end: 'source' | 'target', to: string, pin?: string): boolean {
  const edge = Diagram.edge(d, id)
  if (!edge || !canConnect(d, end === 'source' ? to : edge.source, end === 'target' ? to : edge.target)) return false
  edge[end] = to
  edge.data[`${end}Pin`] = pin
  return true
}

/** Takes boxes and lines out, with the lines that would lead nowhere. */
export function remove(d: Diagram, nodes: readonly string[], edges: readonly string[]): void {
  const gone = new Set(nodes)
  const lines = new Set(edges)
  d.nodes = d.nodes.filter((n) => !gone.has(n.id))
  d.edges = d.edges.filter((e) => !lines.has(e.id) && !gone.has(e.source) && !gone.has(e.target))
  for (const n of d.nodes) if (n.data.contains?.some((id) => gone.has(id))) n.data.contains = n.data.contains.filter((id) => !gone.has(id))
  if (d.kind === 'uml-sequence') renumber(d)
}

/** The boxes and everything in those that are frames. */
export function withMembers(d: Diagram, ids: readonly string[]): Set<string> {
  return new Set([...ids, ...nodesOf(d, ids).filter(isContainer).flatMap((n) => membersOf(d, n.id))])
}

/** Moves boxes, with what is in them; frames they are dropped in take them, frames they leave let them go. */
export function move(d: Diagram, ids: readonly string[], dx: number, dy: number): void {
  for (const n of nodesOf(d, withMembers(d, ids))) {
    const { x, y } = boxOf(n)
    n.position = { x: Math.round(x + dx), y: Math.round(y + dy) }
  }
  settleInFrames(d, ids)
}

/** The innermost frame that holds the middle of a box and is larger than it. */
function frameUnder(d: Diagram, n: Node, inside: ReadonlySet<string>): string | null {
  const box = boxOf(n)
  const c = Rect.center(box)
  const frames = d.nodes.filter((f) => isContainer(f) && f.id !== n.id && !inside.has(f.id)).map((f) => ({ id: f.id, r: boxOf(f) }))
  return frames.filter(({ r }) => Rect.contains(r, c.x, c.y) && r.w * r.h > box.w * box.h).sort((a, b) => a.r.w * a.r.h - b.r.w * b.r.h)[0]?.id ?? null
}

/** Puts boxes into the frames they lie in now. */
function settleInFrames(d: Diagram, ids: readonly string[]): void {
  if (Kind.isWhole(Diagram.kind(d))) return
  const parents = parentMap(d)
  const chosen = new Set(ids)
  const touched = new Set<string>()
  for (const n of nodesOf(d, ids)) {
    // What moves inside a frame that moves too stays in it.
    if (ancestors(parents, n.id).some((id) => chosen.has(id))) continue
    const frame = frameUnder(d, n, new Set([...chosen, ...membersOf(d, n.id)]))
    if (frame !== (parents.get(n.id) ?? null)) putInto(d, n.id, frame)
    if (frame) touched.add(frame)
  }
  growFrames(d, touched)
}

/** Puts a box into a frame (null: into none). */
export function putInto(d: Diagram, id: string, frame: string | null): void {
  for (const n of d.nodes) if (n.data.contains?.includes(id)) n.data.contains = n.data.contains.filter((other) => other !== id)
  const into = frame && Diagram.node(d, frame)
  if (into) into.data.contains = [...(into.data.contains ?? []), id]
}

/** A frame of this type around its members. */
function around(type: string, { x, y, w, h }: Rect): Rect {
  const { side, top } = frameLook(type)
  return { x: x - side, y: y - top, w: w + 2 * side, h: h + top + side }
}

/** Makes frames large enough for what is in them; never smaller than the user made them. */
export function growFrames(d: Diagram, only: ReadonlySet<string> | null = null): void {
  const parents = parentMap(d)
  const deepest = (n: Node): number => ancestors(parents, n.id).length
  const wanted = only && new Set([...only].flatMap((id) => [id, ...ancestors(parents, id)]))
  for (const frame of d.nodes.filter((n) => isContainer(n) && (!wanted || wanted.has(n.id))).sort((a, b) => deepest(b) - deepest(a))) {
    const members = Rect.bounds(d.nodes.filter((n) => parents.get(n.id) === frame.id && n.position).map(boxOf))
    if (!members) continue
    const needed = around(frame.type, members)
    const all = frame.position ? Rect.union(boxOf(frame), needed) : needed
    frame.position = { x: Math.round(all.x), y: Math.round(all.y) }
    frame.data.size = { w: Math.round(all.w), h: Math.round(all.h) }
  }
}

/** The least size of a box: a frame holds its members, a shape its words. */
export function leastSize(d: Diagram, id: string): Rect | null {
  const parents = parentMap(d)
  const members = Rect.bounds(d.nodes.filter((n) => parents.get(n.id) === id).map(boxOf))
  return members && around(Diagram.node(d, id)!.type, members)
}

export function resize(d: Diagram, id: string, to: Rect): void {
  const node = Diagram.node(d, id)
  if (!node || !isResizable(node)) return
  node.position = { x: Math.round(to.x), y: Math.round(to.y) }
  node.data.size = { w: Math.round(to.w), h: Math.round(to.h) }
  const frame = parentMap(d).get(id)
  if (frame) growFrames(d, new Set([frame]))
}

const FRAME_TYPES = ['zone', 'trust-boundary', 'package', 'system', 'block', 'lane', 'column', 'section', 'activity', 'rack', 'structure', 'room', 'panel']
/** The type a new frame has in this kind of diagram; null when it knows none. */
export const frameType = (d: Diagram): string | null => {
  const { nodes } = Kind.rules(Diagram.kind(d))
  return Kind.isWhole(Diagram.kind(d)) ? null : (FRAME_TYPES.find((type) => nodes.includes(type)) ?? null)
}

/** Draws a frame around boxes and returns its id. */
export function group(d: Diagram, ids: readonly string[]): string | null {
  const type = frameType(d)
  const parents = parentMap(d)
  const chosen = new Set(ids)
  const outer = nodesOf(d, ids).filter((n) => !ancestors(parents, n.id).some((id) => chosen.has(id)))
  if (!type || !outer.length) return null
  const first = parents.get(outer[0]!.id)
  const shared = first && outer.every((n) => parents.get(n.id) === first) ? first : null
  const frame: Node = { id: uniqueId('group', Diagram.takenIds(d)), type, label: t('diagrams.new_group'), data: { contains: [] } }
  for (const n of outer) putInto(d, n.id, null)
  frame.data.contains = outer.map((n) => n.id)
  d.nodes.unshift(frame)
  if (shared) putInto(d, frame.id, shared)
  growFrames(d, new Set([frame.id]))
  return frame.id
}

/** Takes a frame away and leaves what was in it, in the frame around it. Returns what was in it. */
export function ungroup(d: Diagram, id: string): string[] {
  const frame = Diagram.node(d, id)
  if (!frame || !isContainer(frame)) return []
  const members = [...(frame.data.contains ?? [])]
  const outer = parentMap(d).get(id) ?? null
  for (const member of members) putInto(d, member, outer)
  remove(d, [id], [])
  return members
}

export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

const ALIGNED: Record<Alignment, (box: Rect, all: Rect) => Pos> = {
  left: (box, all) => ({ x: all.x, y: box.y }),
  center: (box, all) => ({ x: all.x + (all.w - box.w) / 2, y: box.y }),
  right: (box, all) => ({ x: all.x + all.w - box.w, y: box.y }),
  top: (box, all) => ({ x: box.x, y: all.y }),
  middle: (box, all) => ({ x: box.x, y: all.y + (all.h - box.h) / 2 }),
  bottom: (box, all) => ({ x: box.x, y: all.y + all.h - box.h })
}

/** The boxes that move by themselves when `ids` do: not those whose frame is among them. */
function leaders(d: Diagram, ids: readonly string[]): Node[] {
  const parents = parentMap(d)
  const chosen = new Set(ids)
  return nodesOf(d, ids).filter((n) => !ancestors(parents, n.id).some((id) => chosen.has(id)))
}

function moveTo(d: Diagram, n: Node, to: Pos): void {
  const { x, y } = boxOf(n)
  for (const member of nodesOf(d, withMembers(d, [n.id]))) {
    const at = boxOf(member)
    member.position = { x: Math.round(at.x + to.x - x), y: Math.round(at.y + to.y - y) }
  }
}

export function align(d: Diagram, ids: readonly string[], how: Alignment): void {
  const boxes = leaders(d, ids)
  const all = Rect.bounds(boxes.map(boxOf))
  if (!all || boxes.length < 2) return
  for (const n of boxes) moveTo(d, n, ALIGNED[how](boxOf(n), all))
  growFrames(d)
}

/** Puts the same room between boxes; the first and the last stay. */
export function distribute(d: Diagram, ids: readonly string[], axis: 'x' | 'y'): void {
  const length = axis === 'x' ? 'w' : 'h'
  const boxes = leaders(d, ids).sort((a, b) => boxOf(a)[axis] - boxOf(b)[axis])
  if (boxes.length < 3) return
  const rects = boxes.map(boxOf)
  const [first, last] = [rects[0]!, rects.at(-1)!]
  const room = (last[axis] + last[length] - first[axis] - rects.reduce((sum, r) => sum + r[length], 0)) / (boxes.length - 1)
  let next = first[axis]
  boxes.forEach((n, i) => {
    moveTo(d, n, { ...rects[i]!, [axis]: next })
    next += rects[i]![length] + room
  })
  growFrames(d)
}

/** Turns a line around, with its pins and multiplicities. */
export function reverse(d: Diagram, id: string): void {
  const edge = Diagram.edge(d, id)
  if (!edge) return
  const { data } = edge
  Object.assign(edge, { source: edge.target, target: edge.source })
  Object.assign(data, { sourcePin: data.targetPin, targetPin: data.sourcePin, sourceCardinality: data.targetCardinality, targetCardinality: data.sourceCardinality })
}

/** Puts a participant or a message of a sequence diagram at another place in its row. */
export function reorder(d: Diagram, id: string, to: number): void {
  if (Diagram.edge(d, id)) {
    renumber(d)
    const rest = d.edges.filter((e) => e.id !== id).sort((a, b) => a.data.order! - b.data.order!)
    rest.splice(Math.max(0, to), 0, Diagram.edge(d, id)!)
    rest.forEach((e, i) => (e.data.order = i + 1))
    return
  }
  const node = Diagram.node(d, id)
  if (!node) return
  const row = d.nodes.filter((n) => n.type !== 'note' && n.id !== id)
  row.splice(Math.max(0, to), 0, node)
  d.nodes = [...row, ...d.nodes.filter((n) => n.type === 'note' && n.id !== id)]
}

/** The place of a participant among the others, or of a message in time. */
export const placeInRow = (d: Diagram, id: string): number =>
  Diagram.edge(d, id) ? d.edges.toSorted((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0)).findIndex((e) => e.id === id) : d.nodes.filter((n) => n.type !== 'note').findIndex((n) => n.id === id)

/** Boxes and the lines between them, to put into this or another diagram. */
export interface Clip {
  cosmo: 'diagram'
  kind: string
  nodes: Node[]
  edges: Edge[]
}

export function copy(d: Diagram, ids: readonly string[]): Clip {
  const all = withMembers(d, ids)
  return structuredClone({ cosmo: 'diagram', kind: d.kind, nodes: nodesOf(d, all).map((n) => ({ ...n, position: { x: boxOf(n).x, y: boxOf(n).y } })), edges: d.edges.filter((e) => all.has(e.source) && all.has(e.target)) })
}

/** What another program put on the clipboard is no clip. */
export function readClip(text: string): Clip | null {
  if (!text.startsWith('{"cosmo":"diagram"')) return null
  try {
    const { kind, nodes, edges } = JSON.parse(text) as Clip
    const { nodes: read, edges: lines } = Diagram.from({ version: 1, kind, title: '', nodes, edges })
    return { cosmo: 'diagram', kind, nodes: read, edges: lines }
  } catch {
    return null
  }
}

/** Puts a clip in with its middle at `at`, under ids of their own; types this kind does not know become its first. Returns the new ids. */
export function paste(d: Diagram, clip: Clip, at: Pos | null): { nodes: string[]; edges: string[] } {
  const rules = Kind.rules(Diagram.kind(d))
  const { nodes, edges } = structuredClone(clip)
  const area = Rect.bounds(nodes.map(boxOf))
  if (!area) return { nodes: [], edges: [] }
  const c = Rect.center(area)
  const [dx, dy] = at ? [onGrid(at.x - c.x), onGrid(at.y - c.y)] : [3 * GRID_STEP, 3 * GRID_STEP]
  const taken = Diagram.takenIds(d)
  const ids = new Map<string, string>()
  for (const { id } of [...nodes, ...edges]) {
    const next = uniqueId(id, taken)
    taken.add(next)
    ids.set(id, next)
  }
  const frames = nodes.filter(isContainer)
  for (const n of nodes) {
    n.id = ids.get(n.id)!
    if (!rules.nodes.includes(n.type)) n.type = rules.nodes[0]!
    if (n.position) n.position = { x: n.position.x + dx, y: n.position.y + dy }
    if (n.data.contains) n.data.contains = n.data.contains.flatMap((id) => ids.get(id) ?? [])
  }
  for (const e of edges) {
    Object.assign(e, { id: ids.get(e.id)!, source: ids.get(e.source)!, target: ids.get(e.target)! })
    if (!rules.edges.includes(e.type)) e.type = rules.edges[0]!
    if (d.kind === 'uml-sequence') e.data.order = (e.data.order ?? 0) + d.edges.length
  }
  d.nodes.unshift(...frames)
  d.nodes.push(...nodes.filter((n) => !frames.includes(n)))
  d.edges.push(...edges)
  if (d.kind === 'uml-sequence') renumber(d)
  settleInFrames(d, nodes.map((n) => n.id))
  return { nodes: nodes.map((n) => n.id), edges: edges.map((e) => e.id) }
}
