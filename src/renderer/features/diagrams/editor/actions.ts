/** What can be done with a diagram, for the keyboard, the menus and the buttons alike. */

import { Rect } from '../../../../core/diagrams/geometry'
import { ancestors, isContainer, parentMap, sortedMessages } from '../../../../core/diagrams/graph'
import { Kind } from '../../../../core/diagrams/kinds'
import { Diagram, type NodeData, type Pos } from '../../../../core/diagrams/model'
import { toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import * as edits from '../model/edits'
import type { Board } from './board'

const selected = (board: Board): { doc: Diagram | null; nodes: readonly string[]; edges: readonly string[] } => board.editor.state

/** What was copied, for where the clipboard cannot be read. */
let clip: edits.Clip | null = null

export function removeSelected(board: Board): void {
  const { nodes, edges } = selected(board)
  if (nodes.length + edges.length === 0) return
  board.editor.change((d) => edits.remove(d, nodes, edges))
}

export function selectAll(board: Board): void {
  const { doc } = selected(board)
  if (doc) board.editor.select(doc.nodes.map((n) => n.id), doc.edges.map((e) => e.id))
}

/** Adds a box: at `at`, or beside what is selected, or in the middle of what is seen. */
export function add(board: Board, type: string, { at, label, data, write = true }: { at?: Pos; label?: string; data?: NodeData; write?: boolean } = {}): void {
  const { editor } = board
  const { nodes } = editor.state
  const near = !at && nodes.length === 1 ? board.rectOf(nodes[0]!) : null
  const inView = near && Rect.contains(Rect.inflate({ ...board.toWorld({ x: 0, y: 0 }), w: board.stage.size.w / board.stage.view.zoom, h: board.stage.size.h / board.stage.view.zoom }, -40), Rect.center(near).x, Rect.center(near).y)
  const place = at ?? (near && inView ? Rect.center(near) : board.toWorld(board.middle))
  const made = editor.change((d) => edits.addNode(d, type, place, { label, data, beside: !at }))
  if (!made) return
  editor.select([made])
  board.reveal([made])
  if (write && label === undefined) editor.edit(made)
}

/** Adds a message after the last one, from the selected participant. */
export function addMessage(board: Board): void {
  const { doc, nodes } = selected(board)
  if (!doc) return
  const row = doc.nodes.filter((n) => n.type !== 'note').map((n) => n.id)
  const from = nodes.find((id) => row.includes(id)) ?? row[0]
  if (!from) return
  const to = nodes.filter((id) => row.includes(id))[1] ?? row[row.indexOf(from) + 1] ?? row.find((id) => id !== from) ?? from
  const made = board.editor.change((d) => edits.connect(d, from, to))
  if (!made) return
  board.editor.select([], [made])
  board.editor.edit(made)
}

export async function copySelected(board: Board, cuts = false): Promise<void> {
  const { doc, nodes } = selected(board)
  if (!doc || !nodes.length) return
  clip = edits.copy(doc, nodes)
  if (cuts) removeSelected(board)
  await navigator.clipboard.writeText(JSON.stringify(clip)).catch(() => null)
}

export async function pasteCopied(board: Board, at: Pos | null = null): Promise<void> {
  const text = await navigator.clipboard.readText().catch(() => null)
  const taken = text === null ? clip : edits.readClip(text)
  if (taken) putIn(board, taken, at)
}

export function duplicateSelected(board: Board): void {
  const { doc, nodes } = selected(board)
  if (doc && nodes.length) putIn(board, edits.copy(doc, nodes), null)
}

/** Without `at` it comes beside the original when that is in view, else in the middle of the view. */
function putIn(board: Board, taken: edits.Clip, at: Pos | null): void {
  const { x, y } = board.toWorld({ x: 0, y: 0 })
  const { size, view } = board.stage
  const seen = { x, y, w: size.w / view.zoom, h: size.h / view.zoom }
  const area = Rect.bounds(taken.nodes.flatMap((n) => (n.position ? [{ ...n.position, w: 1, h: 1 }] : [])))
  const place = at ?? (area && Rect.intersects(area, seen) ? null : board.toWorld(board.middle))
  const made = board.editor.change((d) => edits.paste(d, taken, place))
  if (!made) return
  board.editor.select(made.nodes, made.edges)
  board.reveal(made.nodes)
}

export function group(board: Board): void {
  const { nodes } = selected(board)
  const made = board.editor.change((d) => edits.group(d, nodes))
  if (made) {
    board.editor.select([made])
    board.editor.edit(made)
  }
}

export function ungroup(board: Board): void {
  const { nodes } = selected(board)
  const freed = board.editor.change((d) => nodes.flatMap((id) => edits.ungroup(d, id)))
  if (freed?.length) board.editor.select(freed)
}

export function align(board: Board, how: edits.Alignment): void {
  const { doc, nodes } = selected(board)
  if (doc && !Kind.isWhole(Diagram.kind(doc))) board.editor.change((d) => edits.align(d, nodes, how))
}
export function distribute(board: Board, axis: 'x' | 'y'): void {
  const { doc, nodes } = selected(board)
  if (doc && !Kind.isWhole(Diagram.kind(doc))) board.editor.change((d) => edits.distribute(d, nodes, axis))
}

/** Moves the selection a little; where the order gives the places, to the next one. */
export function nudge(board: Board, dx: number, dy: number): void {
  const { doc, nodes, edges } = selected(board)
  if (!doc) return
  if (Kind.isWhole(Diagram.kind(doc))) {
    const isSequence = doc.kind === 'uml-sequence'
    const [id, by] = isSequence && edges.length ? [edges[0]!, Math.sign(dy)] : [nodes[0], Math.sign(isSequence ? dx : dx || dy)]
    if (id && by) board.editor.change((d) => edits.reorder(d, id, edits.placeInRow(d, id) + by))
    return
  }
  board.editor.change((d) => edits.move(d, nodes, dx, dy), `nudge ${nodes.join(' ')}`)
  board.reveal(nodes)
}

/** The next box in reading order: frames, then what is in them. */
export function step(board: Board, by: 1 | -1): void {
  const { doc, nodes, edges } = selected(board)
  const { shown } = board
  if (!doc?.nodes.length || !shown) return
  if (doc.kind === 'uml-sequence' && edges.length) {
    const row = sortedMessages(doc).map((i) => doc.edges[i]!.id)
    const next = row[(row.indexOf(edges[0]!) + by + row.length) % row.length]!
    board.editor.select([], [next])
    return board.reveal([], [next])
  }
  const parents = parentMap(doc)
  const placeOf = (id: string): number[] => [...ancestors(parents, id).toReversed(), id].flatMap((one) => {
    const r = board.rectOf(one) ?? { x: 0, y: 0 }
    return [Math.round(r.y / 24), r.x]
  })
  const row = doc.nodes.map((n) => ({ id: n.id, place: placeOf(n.id) })).sort(({ place: a }, { place: b }) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!
    return a.length - b.length
  }).map(({ id }) => id)
  const now = nodes.length ? row.indexOf(nodes.at(-1)!) : by > 0 ? -1 : 0
  const next = row[(now + by + row.length) % row.length]!
  board.editor.select([next])
  board.reveal([next])
}

/** Goes along a line to the box in that direction: the nearest one it is connected with, else the nearest of all. */
export function walk(board: Board, dx: number, dy: number): void {
  const { doc, nodes } = selected(board)
  const from = nodes.length === 1 ? board.rectOf(nodes[0]!) : null
  if (!doc || !from) return step(board, dx + dy > 0 ? 1 : -1)
  const id = nodes[0]!
  const linked = new Set(doc.edges.flatMap((e) => (e.source === id ? [e.target] : e.target === id ? [e.source] : [])))
  const c = Rect.center(from)
  const ahead = doc.nodes.filter((n) => n.id !== id && !isContainer(n)).flatMap((n) => {
    const r = board.rectOf(n.id)
    if (!r) return []
    const to = Rect.center(r)
    const along = (to.x - c.x) * dx + (to.y - c.y) * dy
    const across = Math.abs((to.x - c.x) * dy) + Math.abs((to.y - c.y) * dx)
    return along > 4 && along * 1.5 >= across ? [{ id: n.id, away: along + across * 2 - (linked.has(n.id) ? 1e5 : 0) }] : []
  }).sort((a, b) => a.away - b.away)[0]
  if (!ahead) return
  board.editor.select([ahead.id])
  board.reveal([ahead.id])
}

/** The label of a box or a line was written. */
export function rename(board: Board, id: string, text: string): void {
  board.editor.change((d) => {
    const thing = Diagram.node(d, id) ?? Diagram.edge(d, id)
    if (thing) thing.label = text.trim()
  })
}

/** What a kind's diagrams are made of, the plain shapes last. */
export const partsOf = (d: Diagram): { nodes: readonly string[]; edges: readonly string[] } => Kind.rules(Diagram.kind(d))

export function arranged(board: Board): void {
  void board.editor.arrange().then(() => board.fitWhenDrawn(), (error: Error) => toast({ title: error.message, tone: 'err' }))
}

/** The names of what is selected, for a sentence about it. */
export function namesOf(doc: Diagram, ids: readonly string[]): string {
  const names = ids.map((id) => Diagram.node(doc, id)?.label || Diagram.edge(doc, id)?.label || id)
  return names.length > 2 ? t('diagrams.names_more', { names: names.slice(0, 2).join(', '), n: names.length - 2 }) : names.join(', ')
}
