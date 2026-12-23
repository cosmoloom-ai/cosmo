import { Rect } from '../../../../core/diagrams/geometry'
import { Diagram, type Pos, type Size } from '../../../../core/diagrams/model'
import { build } from '../../../../core/diagrams/scene'
import type { NodeBox, Route } from '../../../../core/diagrams/scene/types'
import { changedIds } from '../../../../shared/diagram_merge'
import { t } from '../../../lib/i18n'
import { api, follow, live } from '../../../lib/ipc'
import { engine } from '../engine/client'
import { around, type Drawn, type DrawnPart, patched, toDrawn } from '../engine/drawn'
import { pinsOf } from '../model/hit'
import { fitView, reveal, type Room, toWorld, type View, zoomAt } from '../model/view'
import { addPictures } from '../paint/icons'
import type { Look } from '../paint/look'
import { NOTHING_OVER, type Overlay, paintOver } from '../paint/over'
import { Stage } from '../paint/stage'
import type { Editor, EditorState } from './editor'

/** A change of more things than this waits for the whole drawing. */
const MOST_AHEAD = 150
const FLASH_MS = 2200

interface Shown extends Drawn {
  doc: Diagram
}

/** Draws an editor's diagram on a canvas: keeps the picture up to date, and knows what lies where. */
export class Board {
  readonly stage: Stage
  /** The last whole drawing, with the changes that were drawn ahead of it. */
  shown: Shown | null = null
  pins: ReturnType<typeof pinsOf> = []
  room: Room = { left: 16, top: 16, right: 16, bottom: 16 }
  private overlay: Overlay = NOTHING_OVER
  private icons: Record<string, string> = {}
  private iconsOf = ''
  private asked: Diagram | null = null
  private running = false
  private isAhead = false
  private wantsFit = false
  /** A large change is not on the canvas yet: nothing can be taken from where it was. */
  isBehind = false
  private flash: { ids: readonly string[]; from: number } | null = null
  private readonly stops: (() => void)[] = []
  private readonly viewers = new Set<() => void>()
  private readonly watchers = new Set<() => void>()

  constructor(canvas: HTMLCanvasElement, readonly editor: Editor, private look: Look) {
    this.stage = new Stage(canvas, look)
    this.stage.over = (ctx, view) => {
      const { flash } = this
      const left = flash ? 1 - (performance.now() - flash.from) / FLASH_MS : 0
      if (left <= 0) this.flash = null
      paintOver(ctx, view, this.look, { ...this.overlay, flash: flash && left > 0 ? { rects: this.rectsOf(flash.ids), left } : null })
      return left > 0
    }
    this.stage.onView = () => {
      for (const look of this.viewers) look()
    }
    this.stops.push(editor.use.subscribe((state, before) => this.follow(state, before)))
    let isFirst = true
    this.stops.push(follow(live.diagrams.packs, 'all', () => {
      if (!isFirst) this.refreshIcons()
      isFirst = false
    }))
    if (editor.state.doc) this.redraw(editor.state.doc)
  }

  dispose(): void {
    for (const stop of this.stops) stop()
    this.editor.view = this.stage.view
    this.stage.dispose()
  }

  /** Calls `run` when the view moves. */
  onView(run: () => void): () => void {
    this.viewers.add(run)
    return () => void this.viewers.delete(run)
  }
  /** Calls `run` when the picture changed: what lies over the canvas has to follow. */
  onDrawn(run: () => void): () => void {
    this.watchers.add(run)
    return () => void this.watchers.delete(run)
  }

  setLook(look: Look): void {
    this.look = look
    this.stage.setLook(look)
  }

  /** The language changed: the drawing has words of its own. */
  refresh(): void {
    if (this.editor.state.doc) this.redraw(this.editor.state.doc)
  }

  private refreshIcons(): void {
    this.iconsOf = ''
    this.refresh()
  }

  private follow(state: EditorState, before: EditorState): void {
    if (state.doc && state.doc !== before.doc) {
      if (before.doc) this.drawAhead(before.doc, state.doc)
      this.redraw(state.doc)
    }
    if (state.news && state.news !== before.news) this.flash = { ids: state.news.ids, from: performance.now() }
    this.stage.request()
  }

  /** Asks for the whole drawing; while one is being made only the newest is remembered. */
  private redraw(doc: Diagram): void {
    this.asked = doc
    if (!this.running) void this.draw()
  }

  private async draw(): Promise<void> {
    this.running = true
    while (this.asked) {
      const doc = this.asked
      this.asked = null
      try {
        await this.findIcons(doc)
        const drawn = await engine.ask('draw', { diagram: doc, icons: this.icons })
        // An older drawing would take away what was drawn ahead of it.
        if (this.asked && this.isAhead) continue
        this.isAhead = false
        this.isBehind = false
        this.shown = { ...drawn, doc }
        this.pins = doc.kind === 'hw-schematic' || doc.kind === 'fpga-block' ? pinsOf(doc, drawn.boxes) : []
        this.settleView(drawn.extent, doc)
        if (this.wantsFit) this.fit()
        this.wantsFit = false
        this.stage.show(drawn.parts)
        for (const watch of this.watchers) watch()
      } catch (error) {
        console.error(error)
      }
    }
    this.running = false
  }

  /** The vendor icons of a diagram, asked for only when a box could have another than before. */
  private async findIcons(doc: Diagram): Promise<void> {
    const wanted = doc.nodes.filter(({ data }) => data.provider || data.icon || data.service)
    const key = JSON.stringify(wanted.map(({ id, type, data }) => [id, type, data.provider, data.service, data.category, data.icon]))
    if (key === this.iconsOf) return
    const { icons, pictures } = wanted.length ? await api.diagrams.packIcons(wanted) : { icons: [], pictures: {} }
    await addPictures(pictures)
    this.iconsOf = key
    this.icons = Object.fromEntries(wanted.flatMap(({ id }, i) => (icons[i] ? [[id, icons[i]]] : [])))
  }

  /** The first drawing is shown whole. After that the view is the user's; an empty canvas that gets its first box keeps it too. */
  private settleView(extent: Rect, doc: Diagram): void {
    if (this.editor.touched || !doc.nodes.length || !this.stage.size.w) return
    this.stage.setView(fitView(extent, this.stage.size, this.room))
  }

  /** The canvas has another size. */
  resize(size: Size, ratio: number): void {
    const { stage, shown } = this
    const isFirst = !stage.size.w
    if (isFirst) stage.view = this.editor.view ?? { x: size.w / 2, y: size.h / 2, zoom: 1 }
    // What was in the middle stays there.
    else if (this.editor.touched) stage.view = { ...stage.view, x: stage.view.x + (size.w - stage.size.w) / 2, y: stage.view.y + (size.h - stage.size.h) / 2 }
    stage.resize(size, ratio)
    if (shown) this.settleView(shown.extent, shown.doc)
    stage.onView()
  }

  /** Draws what a change touched at once, with quick lines; the whole drawing follows. */
  private drawAhead(before: Diagram, after: Diagram): void {
    const { shown } = this
    if (!shown || after.kind === 'uml-sequence') return
    const kept = Diagram.takenIds(after)
    const gone = new Set([...Diagram.takenIds(before)].filter((id) => !kept.has(id)))
    const changed = new Set(changedIds(before, after))
    const nodes = new Set(after.nodes.filter((n) => changed.has(n.id)).map((n) => n.id))
    const edges = new Set(after.edges.filter((e) => changed.has(e.id) || nodes.has(e.source) || nodes.has(e.target)).map((e) => e.id))
    if (nodes.size + edges.size > MOST_AHEAD) return void (this.isBehind = true)
    const { parts, boxes, routes } = this.partial(after, nodes, edges)
    const old = new Map(shown.doc.edges.map((e, i) => [e.id, shown.routes[i]!]))
    this.isAhead = true
    this.shown = {
      ...shown, doc: after, parts: patched(shown.parts, parts, gone),
      boxes: new Map(after.nodes.flatMap(({ id }) => {
        const [fresh, was] = [boxes.get(id), shown.boxes.get(id)]
        return fresh ? [[id, { ...fresh, depth: was?.depth ?? fresh.depth }] as const] : was ? [[id, was] as const] : []
      })),
      routes: after.edges.map((e) => routes.get(e.id) ?? old.get(e.id) ?? NO_ROUTE)
    }
    this.stage.show(this.shown.parts)
    for (const watch of this.watchers) watch()
  }

  /** Some boxes and lines as they would be drawn, with quick lines. */
  partial(doc: Diagram, nodes: ReadonlySet<string>, edges: ReadonlySet<string>): { parts: DrawnPart[]; boxes: Map<string, NodeBox>; routes: Map<string, Route> } {
    const some = around(doc, nodes, edges)
    const { parts, boxes, routes } = toDrawn(build(some, { t, fast: true, packIcon: (n) => this.icons[n.id] ?? null }))
    return {
      parts: parts.filter(({ of }) => nodes.has(of) || edges.has(of)),
      boxes: new Map([...boxes].filter(([id]) => nodes.has(id))),
      routes: new Map(some.edges.map((e, i) => [e.id, routes[i]!]))
    }
  }

  setOverlay(overlay: Partial<Overlay>): void {
    this.overlay = { ...this.overlay, ...overlay }
    this.stage.request()
  }

  rectOf(id: string): Rect | null {
    return this.shown?.boxes.get(id)?.r ?? null
  }
  rectsOf(ids: Iterable<string>): Rect[] {
    return [...ids].flatMap((id) => this.rectOf(id) ?? [])
  }
  routeOf(id: string): Route | null {
    const i = this.shown?.doc.edges.findIndex((e) => e.id === id) ?? -1
    return i < 0 ? null : (this.shown!.routes[i] ?? null)
  }

  /** Where a mark on a box or a line goes. */
  placeOf(id: string): Pos | null {
    const r = this.rectOf(id)
    if (r) return { x: r.x + r.w, y: r.y }
    const route = this.routeOf(id)
    return route && (route.label_at ?? route.pts[Math.floor(route.pts.length / 2)] ?? null)
  }

  /** The room that boxes and lines take. */
  areaOf(nodes: readonly string[], edges: readonly string[] = []): Rect | null {
    const lines = edges.flatMap((id) => {
      const pts = this.routeOf(id)?.pts ?? []
      return Rect.bounds(pts.map((p) => ({ ...p, w: 0, h: 0 }))) ?? []
    })
    return Rect.bounds([...this.rectsOf(nodes), ...lines])
  }

  toWorld(p: Pos): Pos {
    return toWorld(this.stage.view, p)
  }

  /** Moves the view because the user wants it. */
  setView(view: View): void {
    this.editor.touched = true
    this.stage.setView(view)
  }
  /** The middle of what the panels leave free. */
  get middle(): Pos {
    const { size: { w, h } } = this.stage
    const { left, right, top, bottom } = this.room
    return { x: (left + w - right) / 2, y: (top + h - bottom) / 2 }
  }
  zoom(factor: number, at: Pos = this.middle): void {
    this.setView(zoomAt(this.stage.view, at, this.stage.view.zoom * factor))
  }
  zoomTo(zoom: number): void {
    this.setView(zoomAt(this.stage.view, this.middle, zoom))
  }
  /** All of it, or what is selected. */
  fit(only: 'all' | 'selection' = 'all'): void {
    const { nodes, edges } = this.editor.state
    const area = only === 'selection' ? this.areaOf(nodes, edges) : this.shown?.extent
    if (area && this.shown?.doc.nodes.length) this.setView(fitView(area, this.stage.size, this.room))
  }
  /** All of it, once the change that was just made is drawn. */
  fitWhenDrawn(): void {
    if (this.running) this.wantsFit = true
    else this.fit()
  }
  /** Brings something into view, and moves nothing when it is there. */
  reveal(nodes: readonly string[], edges: readonly string[] = []): void {
    const area = this.areaOf(nodes, edges)
    if (area) this.setView(reveal(this.stage.view, Rect.inflate(area, 16), this.stage.size, this.room))
  }
}

const NO_ROUTE: Route = { pts: [], curve: false, label: null, label_at: null, label_size: { w: 0, h: 0 }, src_side: null, tgt_side: null }
