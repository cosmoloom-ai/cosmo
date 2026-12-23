import { Rect } from '../../../../core/diagrams/geometry'
import { Diagram, type Node, type Pos } from '../../../../core/diagrams/model'
import type { DrawnPart } from '../engine/drawn'
import { redrawn, stretch } from '../engine/drawn'
import { move, withMembers } from '../model/edits'
import { frameAt } from '../model/hit'
import { snapMove } from '../model/snap'
import type { Board } from './board'
import type { Drag } from './drag'

/** More lines than this are only stretched while the hand moves; they find their way when it lets go. */
const MOST_ROUTED = 40
/** Boxes further from what is moved than this (points of the screen, beyond its own size) are no help to line up with. */
const NEAR = 1200

/** Moves boxes with what is in them. They are lifted off the drawing, so nothing else is painted while the hand moves. */
export function dragBoxes(board: Board, ids: readonly string[], from: Pos): Drag | null {
  const { editor, shown } = board
  const doc = editor.state.doc
  if (!doc || !shown || board.isBehind) return null
  const moving = withMembers(doc, ids)
  const start = Rect.bounds(board.rectsOf(ids))
  if (!start) return null

  const inner = new Set(doc.edges.filter((e) => moving.has(e.source) && moving.has(e.target)).map((e) => e.id))
  const outer = doc.edges.filter((e) => moving.has(e.source) !== moving.has(e.target))
  const outerIds = new Set(outer.map((e) => e.id))
  const isRouted = outer.length <= MOST_ROUTED
  const lines = new Map(shown.parts.filter((part) => part.what === 'line' && outerIds.has(part.of)).map((part) => [part.of, part]))
  const routes = new Map(outer.map((e) => [e.id, board.routeOf(e.id)]))
  board.stage.lift(shown.parts.filter((part) => moving.has(part.of) || inner.has(part.of)), new Set([...outerIds].flatMap((id) => [`line ${id}`, `label ${id}`, `ends ${id}`])))

  const still = [...shown.boxes].filter(([id]) => !moving.has(id))
  const others = still.map(([, box]) => box.r)
  const letGo = editor.hold()
  let [dx, dy] = [0, 0]

  /** The lines between what moves and what stays. */
  const follow = (): DrawnPart[] => {
    if (!outer.length) return []
    if (!isRouted) {
      return outer.flatMap((e) => {
        const [line, route] = [lines.get(e.id), routes.get(e.id)]
        return line && route ? redrawn(line, stretch(route, moving.has(e.source) ? 'source' : 'target', dx, dy), route.curve) : []
      })
    }
    const moved = (n: Node): Node => (moving.has(n.id) && n.position ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)
    return board.partial({ ...doc, nodes: doc.nodes.map(moved) }, new Set(), outerIds).parts
  }
  const finish = (changed: boolean): void => {
    board.stage.drop(changed)
    board.setOverlay({ guides: [], target: null })
    letGo()
  }

  return {
    move(p, { free, even }) {
      let [x, y] = [p.x - from.x, p.y - from.y]
      if (even) [x, y] = Math.abs(x) > Math.abs(y) ? [x, 0] : [0, y]
      const { zoom } = board.stage.view
      const at = { ...start, x: start.x + x, y: start.y + y }
      const near = Rect.inflate(at, NEAR / zoom)
      const snap = free ? { dx: 0, dy: 0, guides: [] } : snapMove(at, others.filter((r) => Rect.intersects(r, near)), zoom)
      dx = Math.round(even && !x ? 0 : x + snap.dx)
      dy = Math.round(even && !y ? 0 : y + snap.dy)
      board.stage.move(dx, dy, follow())
      const into = frameAt(shown.boxes, Rect.center({ ...start, x: start.x + dx, y: start.y + dy }), moving)
      board.setOverlay({ guides: snap.guides, target: into ? board.rectOf(into) : null })
    },
    drop() {
      const changed = dx !== 0 || dy !== 0
      if (changed) editor.change((d) => move(d, ids, dx, dy))
      finish(changed)
    },
    cancel: () => finish(false)
  }
}

/** Moves a participant or a message of a sequence diagram to another place in its row. */
export function dragInRow(board: Board, id: string, from: Pos, reorder: (to: number) => void): Drag | null {
  const doc = board.editor.state.doc
  if (!doc || !board.shown) return null
  const isMessage = Diagram.edge(doc, id) !== null
  const places = isMessage
    ? doc.edges.filter((e) => e.id !== id).map((e) => board.routeOf(e.id)?.pts[0]?.y ?? 0).sort((a, b) => a - b)
    : doc.nodes.filter((n) => n.id !== id && n.type !== 'note').map((n) => Rect.center(board.rectOf(n.id) ?? { x: 0, y: 0, w: 0, h: 0 }).x)
  const area = isMessage ? board.areaOf([], [id]) : board.rectOf(id)
  if (!area) return null
  const letGo = board.editor.hold()
  let to: number | null = null
  const finish = (): void => {
    board.setOverlay({ ghost: null })
    letGo()
  }
  return {
    move(p) {
      const by = isMessage ? { x: 0, y: p.y - from.y } : { x: p.x - from.x, y: 0 }
      const ghost = { ...area, x: area.x + by.x, y: area.y + by.y }
      const at = isMessage ? p.y : Rect.center(ghost).x
      to = places.filter((place) => place < at).length
      board.setOverlay({ ghost: Rect.inflate(ghost, 4) })
    },
    drop() {
      if (to !== null) reorder(to)
      finish()
    },
    cancel: finish
  }
}
