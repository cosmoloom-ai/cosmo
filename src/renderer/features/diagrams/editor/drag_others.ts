import { distance, Rect } from '../../../../core/diagrams/geometry'
import { isContainer } from '../../../../core/diagrams/graph'
import { Diagram, type Pos } from '../../../../core/diagrams/model'
import { nodeSize } from '../../../../core/diagrams/size'
import { canConnect, leastSize, resize } from '../model/edits'
import { hitTest, within } from '../model/hit'
import { snapLine } from '../model/snap'
import type { Board } from './board'
import type { Drag } from './drag'

/** The sides of a box that a handle pulls, by the handle's place in `handlesOf`. */
const PULLS = [['left', 'top'], ['top'], ['right', 'top'], ['right'], ['right', 'bottom'], ['bottom'], ['left', 'bottom'], ['left']] as const
export const CURSORS = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'] as const

/** Pulls a side or a corner of a box. */
export function dragSize(board: Board, id: string, handle: number): Drag | null {
  const { editor } = board
  const doc = editor.state.doc
  const node = doc && Diagram.node(doc, id)
  const start = board.rectOf(id)
  if (!doc || !node || !start || board.isBehind) return null
  const pulls = new Set<string>(PULLS[handle])
  const isFrame = isContainer(node)
  const members = isFrame ? leastSize(doc, id) : null
  const least = isFrame ? { w: 120, h: 80 } : nodeSize({ ...node, data: { ...node.data, size: null } })
  const others = [...board.shown!.boxes].filter(([other]) => other !== id).map(([, box]) => box.r)
  const lines = new Set(doc.edges.filter((e) => e.source === id || e.target === id).map((e) => e.id))
  const hide = new Set([`box ${id}`, ...[...lines].flatMap((line) => [`line ${line}`, `label ${line}`, `ends ${line}`])])
  const letGo = editor.hold()
  let to = start
  if (!isFrame) board.stage.lift([], hide)

  const finish = (changed: boolean): void => {
    if (!isFrame) board.stage.drop(changed)
    board.setOverlay({ ghost: null, resize: null })
    letGo()
  }
  return {
    move(p, { free }) {
      const snap = (v: number, axis: 'x' | 'y'): number => (free ? v : snapLine(v, others, axis, board.stage.view.zoom))
      let [left, top, right, bottom] = [start.x, start.y, start.x + start.w, start.y + start.h]
      const inner = members ?? { x: Infinity, y: Infinity, w: -Infinity, h: -Infinity }
      if (pulls.has('left')) left = Math.min(snap(p.x, 'x'), right - least.w, inner.x)
      if (pulls.has('right')) right = Math.max(snap(p.x, 'x'), left + least.w, members ? inner.x + inner.w : -Infinity)
      if (pulls.has('top')) top = Math.min(snap(p.y, 'y'), bottom - least.h, inner.y)
      if (pulls.has('bottom')) bottom = Math.max(snap(p.y, 'y'), top + least.h, members ? inner.y + inner.h : -Infinity)
      to = { x: left, y: top, w: right - left, h: bottom - top }
      if (isFrame) board.setOverlay({ ghost: to, resize: to })
      else {
        const sized = { ...node, position: { x: to.x, y: to.y }, data: { ...node.data, size: { w: to.w, h: to.h } } }
        board.stage.move(0, 0, board.partial({ ...doc, nodes: doc.nodes.map((n) => (n.id === id ? sized : n)) }, new Set([id]), lines).parts)
        board.setOverlay({ resize: to, boxes: [to] })
      }
    },
    drop() {
      const changed = JSON.stringify(to) !== JSON.stringify(start)
      if (changed) editor.change((d) => resize(d, id, to))
      finish(changed)
    },
    cancel: () => finish(false)
  }
}

export interface Socket {
  id: string
  pin?: string
}

/** The place on a box's border towards `p`, where a line that is being pulled starts. */
function borderTowards(r: Rect, p: Pos): Pos {
  const c = Rect.center(r)
  const scale = Math.min(r.w / 2 / Math.max(1e-6, Math.abs(p.x - c.x)), r.h / 2 / Math.max(1e-6, Math.abs(p.y - c.y)))
  return scale >= 1 ? c : { x: c.x + (p.x - c.x) * scale, y: c.y + (p.y - c.y) * scale }
}

/** Pulls a line from a box or a pin to another; `done` gets where it was let go, null in the empty. */
export function dragLine(board: Board, from: Socket, done: (to: Socket | null, at: Pos) => void, isReversed = false): Drag | null {
  const doc = board.editor.state.doc
  if (!doc) return null
  const letGo = board.editor.hold()
  const pinAt = (socket: Socket): Pos | null => (socket.pin ? (board.pins.find(({ id, pin }) => id === socket.id && pin === socket.pin)?.at ?? null) : null)
  let to: Socket | null = null
  let at: Pos | null = null
  const finish = (): void => {
    board.setOverlay({ link: null, target: null })
    letGo()
  }
  return {
    move(p) {
      at = p
      const { shown } = board
      const hit = shown && hitTest(shown.doc, shown, p, board.stage.view.zoom, board.pins)
      const found = hit?.kind === 'pin' ? { id: hit.id, pin: hit.pin } : hit?.kind === 'node' ? { id: hit.id } : null
      to = found && (isReversed ? canConnect(doc, found.id, from.id) : canConnect(doc, from.id, found.id)) ? found : null
      const start = pinAt(from) ?? borderTowards(board.rectOf(from.id) ?? { ...p, w: 0, h: 0 }, p)
      board.setOverlay({ link: { from: start, to: (to && pinAt(to)) || p }, target: to ? board.rectOf(to.id) : null })
    },
    drop() {
      finish()
      if (at) done(to, at)
    },
    cancel: finish
  }
}

/** Pulls a frame over what is to be selected. */
export function dragMarquee(board: Board, from: Pos, adds: boolean): Drag {
  const { editor } = board
  const { nodes, edges } = editor.state
  const before = adds ? { nodes, edges } : { nodes: [], edges: [] }
  return {
    move(p) {
      const area = { x: Math.min(from.x, p.x), y: Math.min(from.y, p.y), w: Math.abs(p.x - from.x), h: Math.abs(p.y - from.y) }
      const { shown } = board
      const inside = shown ? within(shown.doc, shown, area) : { nodes: [], edges: [] }
      const all = (old: readonly string[], more: readonly string[]): string[] => [...new Set([...old, ...more])]
      const next = { nodes: all(before.nodes, inside.nodes), edges: all(before.edges, inside.edges) }
      const now = editor.state
      if (next.nodes.join('\n') !== now.nodes.join('\n') || next.edges.join('\n') !== now.edges.join('\n')) editor.select(next.nodes, next.edges)
      board.setOverlay({ marquee: area })
    },
    drop: () => board.setOverlay({ marquee: null }),
    cancel() {
      editor.select(nodes, edges)
      board.setOverlay({ marquee: null })
    }
  }
}

/** Whether `p` is within reach of one of some places; the nearest one's index, else -1. */
export function nearestOf(places: readonly Pos[], p: Pos, reach: number): number {
  let best = -1
  let away = reach
  places.forEach((place, i) => {
    const d = distance(place, p)
    if (d <= away) [best, away] = [i, d]
  })
  return best
}
