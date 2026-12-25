import { describe, expect, it } from 'vitest'
import { Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll } from '../../src/core/diagrams/layout'
import type { Diagram } from '../../src/core/diagrams/model'
import { lookOf } from '../../src/core/diagrams/shapes'
import { around, patched, redrawn, stretch, toDrawn } from '../../src/renderer/features/diagrams/engine/drawn'
import { addNode, align, connect, copy, distribute, group, move, paste, readClip, remove, resize, reverse, ungroup } from '../../src/renderer/features/diagrams/model/edits'
import { edgeFields, nodeFields } from '../../src/renderer/features/diagrams/model/fields'
import { frameAt, hitTest, within } from '../../src/renderer/features/diagrams/model/hit'
import { snapMove } from '../../src/renderer/features/diagrams/model/snap'
import { fitView, isNotch, reveal, toWorld, wheelMove, zoomAt } from '../../src/renderer/features/diagrams/model/view'
import { iconPath } from '../../src/renderer/features/diagrams/paint/icons'
import { diagram, edge, node, sample, scene } from '../core/util/diagram'

const at = (id: string, x: number, y: number, more = {}) => ({ ...node(id, 'box', more), position: { x, y } })
const three = (): Diagram => diagram('freeform', [at('a', 0, 0), at('b', 400, 0), at('c', 0, 260)], [edge('a', 'b', 'arrow')])
const place = (d: Diagram, id: string) => d.nodes.find((n) => n.id === id)!.position!
const holds = (d: Diagram, id: string) => d.nodes.find((n) => n.id === id)?.data.contains

describe('the view', () => {
  const wheel = (more: object) => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...more })
  const asks = (event: ReturnType<typeof wheel>, mac: boolean) => wheelMove(event, isNotch(event, mac))

  it('zooms by a fifth for each notch of a wheel, on every system', () => {
    for (const [event, mac] of [[wheel({ deltaY: -4.000244140625 }), true], [wheel({ deltaY: -100, wheelDeltaY: 120 }), false], [wheel({ deltaY: -3, deltaMode: 1 }), false]] as const) {
      expect(asks(event, mac)).toEqual({ zoom: 1.2 })
      expect(asks({ ...event, deltaY: -event.deltaY }, mac)).toEqual({ zoom: 1 / 1.2 })
    }
  })

  it('moves with a trackpad and zooms with a pinch, or with Ctrl or Cmd', () => {
    expect(asks(wheel({ deltaX: 3, deltaY: -12 }), true)).toEqual({ dx: -3, dy: 12 })
    expect(asks(wheel({ deltaY: -12, wheelDeltaY: 36 }), false)).toEqual({ dx: -0, dy: 12 })
    for (const key of ['ctrlKey', 'metaKey']) {
      const { zoom } = asks(wheel({ deltaY: -10, [key]: true }), true) as { zoom: number }
      expect(zoom).toBeCloseTo(1.105, 3)
    }
    expect(asks(wheel({ deltaY: 100, wheelDeltaY: -120, shiftKey: true }), false)).toEqual({ dx: -100, dy: -0 })
  })

  it('keeps the point under the pointer, within the least and the most zoom', () => {
    const view = { x: 30, y: -20, zoom: 0.8 }
    const pointer = { x: 410, y: 233 }
    for (const zoom of [0.0001, 0.5, 2, 100]) {
      const next = zoomAt(view, pointer, zoom)
      expect(next.zoom).toBe(Math.min(4, Math.max(0.08, zoom)))
      expect(toWorld(next, pointer).x).toBeCloseTo(toWorld(view, pointer).x, 6)
      expect(toWorld(next, pointer).y).toBeCloseTo(toWorld(view, pointer).y, 6)
    }
  })

  it('fits between the panels, and moves only for what is not in sight', () => {
    const size = { w: 1000, h: 700 }
    const room = { left: 72, top: 24, right: 300, bottom: 80 }
    const view = fitView({ x: -50, y: -50, w: 2000, h: 400 }, size, room)
    expect(-50 * view.zoom + view.x).toBeCloseTo(72)
    expect(1950 * view.zoom + view.x).toBeCloseTo(700)
    expect(reveal(view, { x: 0, y: 0, w: 100, h: 100 }, size, room)).toBe(view)
    expect(reveal(view, { x: 2000, y: 0, w: 100, h: 100 }, size, room).x).toBeLessThan(view.x)
  })
})

describe('lines to align to', () => {
  const other = { x: 400, y: 0, w: 160, h: 60 }

  it('draw a box to its neighbours, nearer the closer the view is, else to the grid', () => {
    expect(snapMove({ x: 404, y: 203, w: 160, h: 60 }, [other], 1)).toMatchObject({ dx: -4, dy: -3, guides: [{ from: { x: 400, y: 0 }, to: { x: 400, y: 260 } }] })
    expect(snapMove({ x: 404, y: 203, w: 160, h: 60 }, [other], 4)).toMatchObject({ dx: 4, guides: [] })
    expect(snapMove({ x: 13, y: 203, w: 100, h: 50 }, [], 1)).toEqual({ dx: 3, dy: -3, guides: [] })
  })
})

describe('changes', () => {
  it('leave no line without an end, and no frame with a member that is gone', () => {
    const d = three()
    group(d, ['a', 'b'])
    remove(d, ['a'], [])
    expect(d.edges).toEqual([])
    expect(holds(d, 'group')).toEqual(['b'])
  })

  it('move a frame with everything in it, and take in what is dropped on it', () => {
    const d = three()
    const id = group(d, ['a', 'b'])!
    move(d, [id], 100, 50)
    expect([place(d, 'a'), place(d, 'b'), place(d, 'c')]).toEqual([{ x: 100, y: 50 }, { x: 500, y: 50 }, { x: 0, y: 260 }])
    move(d, ['c'], 250, -200)
    expect(holds(d, id)).toEqual(['a', 'b', 'c'])
    move(d, ['c'], 0, 2000)
    expect(holds(d, id)).toEqual(['a', 'b'])
    expect(ungroup(d, id)).toEqual(['a', 'b'])
    expect(d.nodes.map((n) => n.id).toSorted()).toEqual(['a', 'b', 'c'])
  })

  it('add, connect, turn around and size', () => {
    const d = three()
    const id = addNode(d, 'box', { x: 0, y: 0 })
    expect(new Set(d.nodes.map((n) => n.id)).size).toBe(4)
    const line = connect(d, id, 'c')!
    expect(connect(d, 'a', 'a')).toBeNull()
    reverse(d, line)
    expect(d.edges.at(-1)).toMatchObject({ source: 'c', target: id })
    resize(d, 'a', { x: 0.4, y: 1.6, w: 300.2, h: 200 })
    expect(d.nodes.find((n) => n.id === 'a')).toMatchObject({ position: { x: 0, y: 2 }, data: { size: { w: 300, h: 200 } } })
  })

  it('align and distribute, the outer ones staying', () => {
    const d = diagram('freeform', [at('a', 0, 0), at('b', 230, 40), at('c', 900, 90)])
    align(d, ['a', 'b', 'c'], 'top')
    expect(['a', 'b', 'c'].map((id) => place(d, id).y)).toEqual([0, 0, 0])
    distribute(d, ['a', 'b', 'c'], 'x')
    expect(['a', 'b', 'c'].map((id) => place(d, id).x)).toEqual([0, 450, 900])
  })

  it('paste under new ids, with the lines between them, also into another kind', () => {
    const d = three()
    const clip = readClip(JSON.stringify(copy(d, ['a', 'b'])))!
    const made = paste(d, clip, null)
    expect(d.nodes).toHaveLength(5)
    expect(made.edges).toHaveLength(1)
    expect(d.edges.at(-1)).toMatchObject({ source: made.nodes[0], target: made.nodes[1] })
    const classes = diagram('uml-class', [])
    paste(classes, clip, { x: 0, y: 0 })
    expect(classes.nodes.map((n) => n.type)).toEqual(['class', 'class'])
    for (const text of ['', 'a text', '{"cosmo":"diagram"', '{"cosmo":"diagram","nodes":7}']) expect(readClip(text), text).toBeNull()
  })
})

describe('fields', () => {
  it('give back what is written in them, and forget what is emptied', () => {
    const box = node('a', 'class')
    for (const field of nodeFields(diagram('uml-class', [box]), box, false)) {
      const before = field.read(box)
      field.write(box, before)
      expect(field.read(box), field.key).toBe(before)
    }
    const line = edge('a', 'b', 'association')
    const field = edgeFields(line).find(({ key }) => key !== 'label')!
    field.write(line, '0..*')
    expect(field.read(line)).toBe('0..*')
    field.write(line, ' ')
    expect(line.data).toEqual({})
  })
})

describe('what is under the pointer', () => {
  const d = three()
  const id = group(d, ['a', 'b'])!
  const { boxes, routes } = scene(d)

  it('is a box before a line before a frame, whose inside is empty canvas', () => {
    const middle = (of: string) => ({ x: boxes.get(of)!.r.x + boxes.get(of)!.r.w / 2, y: boxes.get(of)!.r.y + boxes.get(of)!.r.h / 2 })
    expect(hitTest(d, { boxes, routes }, middle('a'), 1)).toEqual({ kind: 'node', id: 'a' })
    const [from, to] = [routes[0]!.pts[0]!, routes[0]!.pts.at(-1)!]
    expect(hitTest(d, { boxes, routes }, { x: (from.x + to.x) / 2, y: from.y + 2 }, 1)).toEqual({ kind: 'edge', id: d.edges[0]!.id })
    const frame = boxes.get(id)!.r
    expect(hitTest(d, { boxes, routes }, { x: frame.x + 40, y: frame.y + 10 }, 1)).toEqual({ kind: 'node', id })
    const inside = { x: middle('a').x + 200, y: frame.y + frame.h - 12 }
    expect(hitTest(d, { boxes, routes }, inside, 1)).toBeNull()
    expect(frameAt(boxes, inside, new Set())).toBe(id)
    expect(within(d, { boxes, routes }, { x: -10, y: 250, w: 400, h: 400 })).toEqual({ nodes: ['c'], edges: [] })
  })
})

describe('a drawing that is changed in part', () => {
  it('is what a new one would be', () => {
    const d = three()
    const old = toDrawn(scene(d))
    d.nodes[2]!.label = 'Letters'
    d.edges[0]!.label = 'places'
    const [nodes, edges] = [new Set(['c']), new Set([d.edges[0]!.id])]
    const part = toDrawn(scene(around(d, nodes, edges))).parts.filter(({ of }) => nodes.has(of) || edges.has(of))
    const look = (parts: typeof part) => parts.map(({ key, hash }) => `${key} ${hash}`).toSorted()
    expect(look(patched(old.parts, part, new Set()))).toEqual(look(toDrawn(scene(d)).parts))
    expect(patched(old.parts, [], new Set(['c'])).some(({ of }) => of === 'c')).toBe(false)
  })

  it('knows the room of what is round', () => {
    const d = diagram('gitflow', [{ ...node('c', 'commit', {}, { label: '' }), position: { x: 300, y: 40 } }])
    const { bounds } = toDrawn(scene(d)).parts[0]!
    const r = scene(d).boxes.get('c')!.r
    expect(bounds.x).toBeLessThanOrEqual(r.x + 1)
    expect(bounds.x + bounds.w).toBeGreaterThanOrEqual(r.x + r.w - 1)
    expect(bounds.y + bounds.h).toBeGreaterThanOrEqual(r.y + r.h - 1)
    expect(bounds.w).toBeLessThan(3 * r.w)
  })

  it('keeps every piece of a line that is pulled level or upright', () => {
    const pts = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 80 }, { x: 100, y: 80 }]
    expect(stretch({ pts, curve: false }, 'target', 20, 10)).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 90 }, { x: 120, y: 90 }])
    expect(stretch({ pts, curve: false }, 'source', -5, 7)).toEqual([{ x: -5, y: 7 }, { x: 50, y: 7 }, { x: 50, y: 80 }, { x: 100, y: 80 }])
    const line = toDrawn(scene(three())).parts.find(({ what }) => what === 'line')!
    expect(JSON.stringify(redrawn(line, pts, false).items)).toContain('50')
  })
})

it('every icon a drawing, a kind or a type names can be painted', () => {
  const names = new Set<string>()
  for (const kind of Kind.all()) {
    names.add(Kind.icon(kind))
    for (const type of Kind.rules(kind).nodes) names.add(lookOf(type)?.icon ?? 'box')
    for (const i of scene(arrangeAll(sample(kind))).items) if (i.kind === 'icon' && i.icon.kind === 'lucide') names.add(i.icon.name)
  }
  expect(names.size).toBeGreaterThan(100)
  expect([...names].filter((name) => !iconPath({ kind: 'lucide', name })?.d)).toEqual([])
})
