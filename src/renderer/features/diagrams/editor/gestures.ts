import { distance, Rect } from '../../../../core/diagrams/geometry'
import { isContainer } from '../../../../core/diagrams/graph'
import { Kind } from '../../../../core/diagrams/kinds'
import { Diagram, type Pos } from '../../../../core/diagrams/model'
import { isResizable } from '../../../../core/diagrams/size'
import type { DiagramNote } from '../../../../shared/diagrams'
import { MAC } from '../../../lib/commands'
import { addNode, connect, reconnect, reorder } from '../model/edits'
import { hasSockets, type Hit, hitTest } from '../model/hit'
import { isNotch, toWorld, wheelMove, zoomAt } from '../model/view'
import { handlesOf, socketsOf } from '../paint/over'
import type { Board } from './board'
import type { Drag } from './drag'
import { dragBoxes, dragInRow } from './drag_boxes'
import { CURSORS, dragLine, dragMarquee, dragSize, nearestOf, type Socket } from './drag_others'
import type { Editor, EditorState } from './editor'

/** Points of the screen the pointer has to move before a press is a drag. */
const THRESHOLD = 3
const HANDLE_REACH = 7
/** Near the edge of the canvas a drag moves the view, at most this fast (points per frame). */
const EDGE = 28
const EDGE_SPEED = 14

/** What the canvas asks the view around it for. */
export interface Host {
  /** A place for a new note was chosen; `on` null: the diagram. */
  newNote(on: string | null): void
  openNote(id: string): void
}

/** Turns what mouse, trackpad and pen do on the canvas into changes of the view, the selection and the diagram. */
export class Gestures {
  private readonly editor: Editor
  private drag: Drag | null = null
  private press: { at: Pos; id: number; start: () => Drag | null; click: () => void } | null = null
  private pan: { id: number; at: Pos } | null = null
  private last: PointerEvent | null = null
  private scrolling = 0
  private isSpace = false
  /** With the connect tool: the first end was clicked. */
  private from: Socket | null = null
  private notes: readonly DiagramNote[] = []
  private readonly away = new AbortController()

  constructor(private readonly canvas: HTMLCanvasElement, private readonly board: Board, private readonly host: Host) {
    this.editor = board.editor
    const on = <K extends keyof HTMLElementEventMap>(name: K, run: (event: HTMLElementEventMap[K]) => void, passive = true): void =>
      canvas.addEventListener(name, run as EventListener, { signal: this.away.signal, passive })
    on('pointerdown', (event) => this.down(event), false)
    on('pointermove', (event) => this.move(event))
    on('pointerup', () => this.end())
    on('pointercancel', () => this.cancel())
    on('pointerleave', () => { if (!this.drag) board.setOverlay({ hover: null }) })
    on('wheel', (event) => this.wheel(event), false)
    on('dblclick', (event) => this.double(event))
    on('contextmenu', (event) => this.context(event))
    // Another window that comes to the front takes the pointer's capture, while the hand still holds the button: it goes on over the rest of the page.
    const elsewhere = (run: (event: PointerEvent) => void) => (event: PointerEvent): void => { if (event.target !== canvas && (this.pan || this.press || this.drag)) run(event) }
    window.addEventListener('pointermove', elsewhere((event) => this.move(event)), { signal: this.away.signal })
    window.addEventListener('pointerup', elsewhere(() => this.end()), { signal: this.away.signal })
    // Space may be let go in another window.
    window.addEventListener('blur', () => this.setSpace(false), { signal: this.away.signal })
    this.away.signal.addEventListener('abort', this.editor.use.subscribe((state, before) => this.changed(state, before)))
    this.refresh()
  }

  dispose(): void {
    this.cancel()
    this.away.abort()
  }

  setNotes(notes: readonly DiagramNote[]): void {
    this.notes = notes
    this.refresh()
  }

  setSpace(isDown: boolean): void {
    this.isSpace = isDown
    this.setCursor()
  }
  get isBusy(): boolean {
    return this.drag !== null || this.from !== null
  }
  /** The keyboard starts a line at the selected box; `choose` ends it. */
  get linkFrom(): Socket | null {
    return this.from
  }

  private changed(state: EditorState, before: EditorState): void {
    if (state.tool !== before.tool) this.from = null
    if (state.tool !== before.tool || state.nodes !== before.nodes || state.edges !== before.edges || state.editing !== before.editing || state.doc !== before.doc) this.refresh()
    if (state.tool !== before.tool) this.setCursor()
  }

  /** What is over the drawing follows the selection and the drawing. */
  refresh(): void {
    if (this.drag) return
    const { doc, nodes, edges, editing } = this.editor.state
    const { board } = this
    const { zoom } = board.stage.view
    const only = doc && nodes.length === 1 && !edges.length && !editing ? Diagram.node(doc, nodes[0]!) : null
    const box = only && board.rectOf(only.id)
    const line = !nodes.length && edges.length === 1 && doc?.kind !== 'uml-sequence' ? board.routeOf(edges[0]!) : null
    const { from } = this
    board.setOverlay({
      boxes: [...board.rectsOf(nodes), ...(from ? board.rectsOf([from.id]) : [])],
      routes: edges.flatMap((id) => board.routeOf(id) ?? []),
      resize: only && box && (isContainer(only) || isResizable(only)) ? box : null,
      sockets: only && box && hasSockets(doc!) && !isContainer(only) ? socketsOf(box, zoom) : [],
      ends: line && line.pts.length > 1 ? [line.pts[0]!, line.pts.at(-1)!] : [],
      notes: this.notePlaces()
    })
  }

  private notePlaces(): { at: Pos; label: string; sent: boolean }[] {
    return this.notes.flatMap(({ on, sent }, i) => {
      const at = on && this.board.placeOf(on)
      return at ? [{ at, label: String(i + 1), sent: sent !== null }] : []
    })
  }

  private at(event: MouseEvent): { screen: Pos; p: Pos } {
    const box = this.canvas.getBoundingClientRect()
    const screen = { x: event.clientX - box.left, y: event.clientY - box.top }
    return { screen, p: toWorld(this.board.stage.view, screen) }
  }

  private hit(p: Pos): Hit {
    const { shown, pins, stage } = this.board
    return shown && hitTest(shown.doc, shown, p, stage.view.zoom, pins)
  }

  private down(event: PointerEvent): void {
    this.canvas.focus({ preventScroll: true })
    if (this.pan || this.press || this.drag) return
    // From here on the view is the user's.
    this.editor.touched = true
    const { screen, p } = this.at(event)
    const { tool } = this.editor.state
    if (event.button === 1 || (event.button === 0 && (this.isSpace || tool === 'hand'))) {
      event.preventDefault()
      this.canvas.setPointerCapture(event.pointerId)
      this.pan = { id: event.pointerId, at: screen }
      this.setCursor()
      return
    }
    if (event.button !== 0) return
    this.canvas.setPointerCapture(event.pointerId)
    this.last = event
    this.press = { at: screen, id: event.pointerId, ...this.pressed(p, event) }
  }

  /** What a press at `p` does when it moves on, and when it does not. */
  private pressed(p: Pos, event: PointerEvent): { start: () => Drag | null; click: () => void } {
    const { board, editor } = this
    const { doc, tool, nodes, edges } = editor.state
    const nothing = { start: () => null, click: () => {} }
    if (!doc) return nothing
    // A line was started with a click, a key or the menu: the next press ends it, whatever the tool.
    if (this.from) return this.ending(this.from, this.hit(p))
    const reach = HANDLE_REACH / board.stage.view.zoom
    const note = this.notes.filter(({ on }) => on && board.placeOf(on))[nearestOf(this.notePlaces().map(({ at }) => at), p, 10 / board.stage.view.zoom)]
    if (note) return { start: () => null, click: () => this.host.openNote(note.id) }
    const hit = this.hit(p)
    if (tool === 'note') return { start: () => null, click: () => this.host.newNote(hit?.id ?? null) }
    if (tool === 'connect') return this.connecting(hit, p)

    const line = edges.length === 1 && !nodes.length && doc.kind !== 'uml-sequence' ? edges[0]! : null
    const route = line && board.routeOf(line)
    if (line && route && route.pts.length > 1) {
      const end = nearestOf([route.pts[0]!, route.pts.at(-1)!], p, reach)
      if (end >= 0) return { start: () => this.pullEnd(line, end === 0 ? 'source' : 'target'), click: () => {} }
    }
    const only = nodes.length === 1 && !edges.length ? Diagram.node(doc, nodes[0]!) : null
    const box = only && board.rectOf(only.id)
    if (only && box) {
      const handle = isContainer(only) || isResizable(only) ? nearestOf(handlesOf(box), p, reach) : -1
      if (handle >= 0) return { start: () => dragSize(board, only.id, handle), click: () => {} }
      if (hasSockets(doc) && !isContainer(only) && nearestOf(socketsOf(box, board.stage.view.zoom), p, reach) >= 0) return { start: () => this.pullLine({ id: only.id }), click: () => this.startLink({ id: only.id }) }
    }
    if (hit?.kind === 'pin') return { start: () => this.pullLine(hit), click: () => editor.select([hit.id]) }
    if (!hit) {
      const adds = event.shiftKey || event.metaKey || event.ctrlKey
      return { start: () => dragMarquee(board, p, adds), click: () => { if (!adds) editor.select([]) } }
    }
    return this.taken(hit, p, event.shiftKey || event.metaKey || event.ctrlKey)
  }

  /** A box or a line was pressed: it is selected at once, so that it can be moved with the same press. */
  private taken(hit: NonNullable<Hit>, p: Pos, adds: boolean): { start: () => Drag | null; click: () => void } {
    const { editor, board } = this
    const { doc, nodes, edges } = editor.state
    const list = hit.kind === 'edge' ? edges : nodes
    const isTaken = list.includes(hit.id)
    const select = (ids: readonly string[]): void => (hit.kind === 'edge' ? editor.select(adds ? nodes : [], ids) : editor.select(ids, adds ? edges : []))
    if (!isTaken) select(adds ? [...list, hit.id] : [hit.id])
    return {
      start: () => {
        if (doc?.kind === 'uml-sequence') return dragInRow(board, hit.id, p, (to) => editor.change((d) => reorder(d, hit.id, to)))
        return hit.kind === 'edge' || (doc && Kind.isWhole(Diagram.kind(doc))) ? null : dragBoxes(board, editor.state.nodes, p)
      },
      // One of several was pressed and not moved: now it is the only one, or with Shift no longer one of them.
      click: () => { if (isTaken) select(adds ? list.filter((id) => id !== hit.id) : [hit.id]) }
    }
  }

  private connecting(hit: Hit, p: Pos): { start: () => Drag | null; click: () => void } {
    const socket: Socket | null = hit?.kind === 'pin' ? { id: hit.id, pin: hit.pin } : hit?.kind === 'node' ? { id: hit.id } : null
    if (!socket) return { start: () => dragMarquee(this.board, p, false), click: () => this.startLink(null) }
    return { start: () => this.pullLine(socket), click: () => this.startLink(socket) }
  }
  /** On a box the line ends there, also when the hand moved a little; anywhere else it is given up. */
  private ending(from: Socket, hit: Hit): { start: () => null; click: () => void } {
    const to: Socket | null = hit?.kind === 'pin' ? { id: hit.id, pin: hit.pin } : hit?.kind === 'node' && hit.id !== from.id ? { id: hit.id } : null
    const end = (): null => {
      if (to) this.choose(to)
      else this.startLink(null)
      return null
    }
    return { start: end, click: end }
  }

  startLink(from: Socket | null): void {
    this.from = from
    if (!from) this.board.setOverlay({ link: null, target: null })
    this.refresh()
  }
  /** The other end of the line that was started. */
  choose(to: Socket): void {
    const { from } = this
    this.startLink(null)
    if (from) this.link(from, to)
  }

  private link(from: Socket, to: Socket): void {
    const id = this.editor.change((d) => connect(d, from.id, to.id, { source: from.pin, target: to.pin }))
    if (id) this.editor.select([], [id])
  }

  /** A line pulled into the empty makes the box it leads to. */
  private pullLine(from: Socket): Drag | null {
    this.from = null
    return dragLine(this.board, from, (to, at) => {
      if (to) return this.link(from, to)
      const { doc } = this.editor.state
      if (!doc || !hasSockets(doc)) return
      const made = this.editor.change((d) => {
        const type = Diagram.node(d, from.id)?.type ?? Kind.rules(Diagram.kind(d)).nodes[0]!
        const id = addNode(d, type, at)
        connect(d, from.id, id)
        return id
      })
      if (made) {
        this.editor.select([made])
        this.editor.edit(made)
      }
    })
  }

  private pullEnd(line: string, end: 'source' | 'target'): Drag | null {
    const edge = this.editor.state.doc && Diagram.edge(this.editor.state.doc, line)
    if (!edge) return null
    const [fixed, pin] = end === 'source' ? [edge.target, edge.data.targetPin] : [edge.source, edge.data.sourcePin]
    return dragLine(this.board, { id: fixed, pin: pin ?? undefined }, (to) => {
      if (to) this.editor.change((d) => reconnect(d, line, end, to.id, to.pin))
      this.editor.select([], [line])
    }, end === 'source')
  }

  private move(event: PointerEvent): void {
    // Let go where nobody told us (over another program): it ends where it was seen last.
    if (event.buttons === 0 && (this.pan || this.press || this.drag)) {
      this.press = null
      return this.end()
    }
    const { screen, p } = this.at(event)
    if (this.pan) {
      const { view } = this.board.stage
      this.board.setView({ ...view, x: view.x + screen.x - this.pan.at.x, y: view.y + screen.y - this.pan.at.y })
      this.pan.at = screen
      return
    }
    this.last = event
    if (this.press && !this.drag) {
      if (distance(this.press.at, screen) < THRESHOLD) return
      const { start } = this.press
      this.press = null
      this.drag = start()
      if (this.drag) {
        this.board.setOverlay({ hover: null, sockets: [], resize: null, ends: [], boxes: [], routes: [] })
      }
    }
    if (this.drag) {
      this.drag.move(p, { free: event.altKey, even: event.shiftKey })
      this.scroll()
      return
    }
    this.hover(p)
  }

  /** Near the edge of the canvas the view goes on by itself. */
  private scroll(): void {
    if (this.scrolling) return
    const step = (): void => {
      this.scrolling = 0
      if (!this.drag || !this.last) return
      const { screen } = this.at(this.last)
      const { w, h } = this.board.stage.size
      const speed = (v: number, length: number): number => {
        const over = v < EDGE ? EDGE - v : v > length - EDGE ? length - EDGE - v : 0
        return Math.max(-1, Math.min(1, over / EDGE)) * EDGE_SPEED
      }
      const [dx, dy] = [speed(screen.x, w), speed(screen.y, h)]
      if (!dx && !dy) return
      const { view } = this.board.stage
      this.board.setView({ ...view, x: view.x + dx, y: view.y + dy })
      this.drag.move(toWorld(this.board.stage.view, screen), { free: this.last.altKey, even: this.last.shiftKey })
      this.scrolling = requestAnimationFrame(step)
    }
    this.scrolling = requestAnimationFrame(step)
  }

  private hover(p: Pos): void {
    const { board, editor } = this
    const { tool, nodes, edges, doc } = editor.state
    if (tool === 'hand' || this.isSpace) return this.setCursor()
    const reach = HANDLE_REACH / board.stage.view.zoom
    const hit = this.hit(p)
    const rect = hit && hit.kind !== 'edge' ? board.rectOf(hit.id) : null
    board.setOverlay({ hover: hit && !nodes.includes(hit.id) ? rect : null })
    if (this.from) {
      const start = board.rectOf(this.from.id)
      if (start) board.setOverlay({ link: { from: Rect.center(start), to: p }, target: rect })
    }
    let cursor = tool === 'connect' ? 'crosshair' : tool === 'note' ? 'copy' : hit ? 'pointer' : 'default'
    const only = tool === 'select' && doc && nodes.length === 1 && !edges.length ? Diagram.node(doc, nodes[0]!) : null
    const box = only && board.rectOf(only.id)
    if (only && box) {
      const handle = isContainer(only) || isResizable(only) ? nearestOf(handlesOf(box), p, reach) : -1
      if (handle >= 0) cursor = CURSORS[handle]!
      else if (hasSockets(doc!) && !isContainer(only) && nearestOf(socketsOf(box, board.stage.view.zoom), p, reach) >= 0) cursor = 'crosshair'
    }
    this.canvas.style.cursor = cursor
  }

  private setCursor(): void {
    const { tool } = this.editor.state
    this.canvas.style.cursor = this.pan ? 'grabbing' : this.isSpace || tool === 'hand' ? 'grab' : tool === 'connect' ? 'crosshair' : tool === 'note' ? 'copy' : 'default'
  }

  /** The button was let go. */
  private end(): void {
    if (this.pan) {
      this.pan = null
      return this.setCursor()
    }
    const { drag, press } = this
    this.drag = null
    this.press = null
    if (drag) {
      drag.drop()
      this.refresh()
    } else press?.click()
  }

  /** Ends what the hand does without a change; true when it did something. */
  cancel(): boolean {
    const { drag, from } = this
    const was = drag !== null || from !== null
    this.drag = null
    this.press = null
    this.pan = null
    this.from = null
    drag?.cancel()
    this.board.setOverlay({ link: null, target: null })
    if (was) this.refresh()
    return was
  }

  private wheel(event: WheelEvent): void {
    event.preventDefault()
    const { board } = this
    const { view } = board.stage
    const step = wheelMove(event, isNotch(event, MAC))
    if ('zoom' in step) board.setView(zoomAt(view, this.at(event).screen, view.zoom * step.zoom))
    else board.setView({ ...view, x: view.x + step.dx, y: view.y + step.dy })
    if (this.drag && this.last) this.drag.move(this.at(this.last).p, { free: this.last.altKey, even: this.last.shiftKey })
  }

  private double(event: MouseEvent): void {
    const { editor } = this
    const { doc, tool } = editor.state
    if (!doc || tool !== 'select') return
    const { p } = this.at(event)
    const hit = this.hit(p)
    if (hit) return editor.edit(hit.id)
    if (doc.kind === 'uml-sequence') return
    const type = Kind.rules(Diagram.kind(doc)).nodes[0]!
    const made = editor.change((d) => addNode(d, type, p))
    if (!made) return
    editor.select([made])
    editor.edit(made)
  }

  /** A menu is about what lies under the pointer; opened by a key, about what is selected. */
  private context(event: MouseEvent): void {
    if (event.button !== 2 && !event.ctrlKey) return
    const { editor } = this
    const hit = this.hit(this.at(event).p)
    const { nodes, edges } = editor.state
    if (!hit) editor.select([])
    else if (![...nodes, ...edges].includes(hit.id)) {
      if (hit.kind === 'edge') editor.select([], [hit.id])
      else editor.select([hit.id])
    }
  }
}
