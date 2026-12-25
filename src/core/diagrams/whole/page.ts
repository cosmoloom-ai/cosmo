import { Rect } from '../geometry'
import type { Diagram, Node, Pos } from '../model'
import { note } from '../scene/flow'
import type { Opts } from '../scene/options'
import { box, Painter } from '../scene/painter'
import type { NodeBox, Route, Scene } from '../scene/types'
import { nodeSize } from '../size'

const EMPTY = (): Route => ({ pts: [], curve: false, label: null, label_at: null, label_size: { w: 0, h: 0 }, src_side: null, tgt_side: null })

/** What a drawing made as a whole collects: its shapes, and where each box and each line of the file is in it. */
export class Page {
  readonly paint = new Painter()
  readonly boxes = new Map<string, NodeBox>()
  private readonly routes: Route[]
  private readonly place: Map<string, number>

  constructor(
    readonly d: Diagram,
    readonly opts: Opts,
  ) {
    this.routes = d.edges.map(EMPTY)
    this.place = new Map(d.edges.map((e, i) => [e.id, i]))
  }

  box(n: Node, r: Rect): Rect {
    this.boxes.set(n.id, { r, frame: false, depth: 0 })
    return r
  }

  rect = (id: string): Rect | undefined => this.boxes.get(id)?.r

  route(edge: string, pts: Pos[], curve = false): void {
    Object.assign(this.routes[this.place.get(edge)!]!, { pts, curve })
  }

  /** The drawing, with its notes at the right. `more` is what is drawn beside the boxes. */
  done(...more: Rect[]): Scene {
    const drawn = Rect.bounds([...more, ...[...this.boxes.values()].map((b) => b.r)]) ?? box(0, 0, 0, 0)
    let y = drawn.y
    for (const n of this.d.nodes) {
      if (n.type !== 'note') continue
      const { w, h } = nodeSize(n)
      note(this, n, this.box(n, box(Rect.right(drawn) + 40, y, w, h)))
      y += h + 16
    }
    const extent = Rect.bounds([drawn, ...[...this.boxes.values()].map((b) => b.r)])!
    return { items: this.paint.items, parts: [], boxes: this.boxes, routes: this.routes, extent }
  }
}
