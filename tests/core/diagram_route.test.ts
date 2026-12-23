import { describe, expect, it } from 'vitest'
import { Rect } from '../../src/core/diagrams/geometry'
import { Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll, arrangeForView } from '../../src/core/diagrams/layout'
import { distance, routeEdges, type EdgeSpec, type RouteBox } from '../../src/core/diagrams/route'
import { onOutline } from '../../src/core/diagrams/route/outline'
import { straighten } from '../../src/core/diagrams/route/path'
import type { Route } from '../../src/core/diagrams/scene'
import { diagram, edge, fixture, labelRect, node, sample, scene, unreadable } from './util/diagram'

const box = (id: string, x: number, y: number, w: number, h: number): RouteBox => ({ id, r: { x, y, w, h }, frame: false, outline: 'rect' })
const spec = (label: string | null, source = 'a', target = 'b'): EdgeSpec => ({ source, target, label, src_pin: null, tgt_pin: null, curve: null, downward: false })

describe('drawings read well', () => {
  it.each(['ux-flow', 'containers', 'data-flow-placed'])('%s: no line through a box, no label on anything', (name) => {
    expect(unreadable(arrangeAll(fixture(name)))).toEqual([])
  })

  it('also with the places someone set by hand', () => {
    expect(unreadable(arrangeForView(fixture('data-flow-placed'))[0])).toEqual([])
  })

  it.each(Kind.all().filter((k) => k !== 'uml-sequence'))('%s with every box and edge it has', (kind) => {
    expect(unreadable(arrangeAll(sample(kind)))).toEqual([])
  })

  it('a large one: 300 boxes, 500 edges', () => {
    const d = arrangeAll(sample('microservice', 300, 500))
    expect(unreadable(d)).toEqual([])
    // edges beside each other have lanes of their own
    const uprights = scene(d).routes.flatMap((r, i) => r.pts.slice(1).flatMap((b, k) => (r.pts[k]!.x === b.x && Math.abs(r.pts[k]!.y - b.y) > 100 ? [`${b.x} ${r.pts[k]!.y} ${b.y} ${i}`] : [])))
    expect(new Set(uprights.map((u) => u.replace(/ \d+$/, ''))).size).toBe(uprights.length)
  })
})

describe('one edge', () => {
  it('goes around a box in its way, at right angles', () => {
    const wall = box('wall', 200, -40, 100, 130)
    const [r] = routeEdges([box('a', 0, 0, 100, 50), wall, box('b', 400, 0, 100, 50)], [spec('calls')], false)
    expect(r!.label_at).not.toBeNull()
    for (let i = 1; i < r!.pts.length; i++) {
      const [a, b] = [r!.pts[i - 1]!, r!.pts[i]!]
      expect(Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y))).toBeLessThan(0.01)
      expect(Rect.intersects(Rect.inflate(Rect.spanning(a, b), 0.01), wall.r)).toBe(false)
    }
  })

  it('has its label where no box is', () => {
    const boxes = [box('a', 0, 0, 120, 60), box('b', 0, 200, 120, 60), box('c', 64, 100, 140, 50)]
    const label = labelRect(routeEdges(boxes, [spec('a fairly long label text')], false)[0]!)!
    for (const b of boxes) expect(Rect.intersects(label, b.r), b.id).toBe(false)
  })

  it('stays empty when an end is missing, and loops when both are the same box', () => {
    const [gone, loop] = routeEdges([box('a', 0, 0, 100, 50)], [spec('x', 'a', 'gone'), spec(null, 'a', 'a')], false)
    expect(gone!.pts).toEqual([])
    expect(loop!.pts).toHaveLength(4)
  })

  it('while something is dragged takes the plain way', () => {
    const [r] = routeEdges([box('a', 0, 0, 100, 50), box('wall', 200, -40, 100, 130), box('b', 400, 0, 100, 50)], [spec('calls')], true)
    expect(r!.pts[0]).toEqual({ x: 100, y: 25 })
    expect(r!.pts.at(-1)).toEqual({ x: 400, y: 25 })
    expect(r!.label_at).toEqual({ x: 250, y: 25 })
  })
})

it('edges between the same two boxes lie beside each other', () => {
  const routes = routeEdges([box('a', 0, 0, 120, 60), box('b', 0, 200, 120, 60)], [spec('one'), spec('two'), spec('three')], false)
  const xs = routes.map((r) => r.pts[0]!.x).sort((a, b) => a - b)
  expect(xs[1]! - xs[0]!).toBeGreaterThanOrEqual(8)
  expect(xs[2]! - xs[1]!).toBeGreaterThanOrEqual(8)
  const labels = routes.map((r) => labelRect(r)!)
  labels.forEach((l, i) => labels.slice(i + 1).forEach((o) => expect(Rect.intersects(l, o)).toBe(false)))
})

it('a crowded place still gets every edge around every box', () => {
  // more boxes than a search over all of them would get through
  const boxes = Array.from({ length: 400 }, (_, i) => box(`b${i}`, (i % 20) * 160, Math.floor(i / 20) * 110, 120, 70))
  const routes = routeEdges(boxes, [spec(null, 'b0', 'b399'), spec(null, 'b19', 'b380'), spec(null, 'b210', 'b9')], false)
  for (const r of routes) {
    for (let i = 1; i < r.pts.length; i++) {
      const run = Rect.inflate(Rect.spanning(r.pts[i - 1]!, r.pts[i]!), 0.01)
      expect(boxes.filter((b) => Rect.intersects(run, Rect.inflate(b.r, -0.5)))).toEqual([])
    }
  }
})

describe('the ends of an edge', () => {
  const b = { x: 0, y: 0, w: 200, h: 100 }

  it('meet the outline that is drawn', () => {
    // straight down onto a diamond, 50 beside its tip: half way down its edge
    expect(onOutline({ x: 150, y: 0 }, 't', b, 'diamond').y).toBeCloseTo(25)
    expect(onOutline({ x: 100, y: 0 }, 't', b, 'diamond')).toEqual({ x: 100, y: 0 })
    expect(onOutline({ x: 0, y: 50 }, 'l', b, 'ellipse')).toEqual({ x: 0, y: 50 })
    expect(onOutline({ x: 30, y: 100 }, 'b', b, 'rect')).toEqual({ x: 30, y: 100 })
    const pill = onOutline({ x: 200, y: 20 }, 'r', b, 'pill')
    expect(pill.x).toBeLessThan(200)
    expect(pill.x).toBeGreaterThan(150)
  })

  it('leave room for a crow’s foot before the first turn', () => {
    const legs = scene(arrangeAll(sample('erd'))).routes.filter((r) => r.pts.length > 2).flatMap((r) => [[r.pts[0]!, r.pts[1]!], [r.pts.at(-1)!, r.pts.at(-2)!]] as const)
    for (const [end, turn] of legs) expect(Math.hypot(end.x - turn.x, end.y - turn.y)).toBeGreaterThanOrEqual(20)
  })

  it('start at the pins they name', () => {
    const pins = [{ name: 'SDA', dir: 'io' }, { name: 'SCL', dir: 'out' }]
    const d = arrangeAll(diagram('hw-schematic', [node('mcu', 'part', { pins }), node('imu', 'part', { pins })], [edge('mcu', 'imu', 'net', { sourcePin: 'SDA', targetPin: 'SDA' }), edge('mcu', 'imu', 'net', { sourcePin: 'SCL', targetPin: 'SCL' }, { id: 'clock' })]))
    const [sda, scl] = scene(d).routes
    expect(sda!.pts[0]!.y).not.toBe(scl!.pts[0]!.y)
    expect(unreadable(d)).toEqual([])
  })
})

it('a turn out and straight back is left out', () => {
  const path = (text: string): { x: number; y: number }[] => text.split(' ').map((p) => ({ x: Number(p.split(',')[0]), y: Number(p.split(',')[1]) }))
  expect(straighten(path('0,0 100,0 100,80 110,80 110,-50 200,-50'))).toEqual(path('0,0 110,0 110,-50 200,-50'))
  expect(straighten(path('0,0 100,0 100,20 120,20 120,0 300,0'))).toEqual(path('0,0 300,0'))
  // around a box: the legs are further apart
  const around = path('0,0 100,0 100,80 180,80 180,-50 300,-50')
  expect(straighten(around)).toEqual(around)
  // both ends stay where they are
  const loop = path('0,0 34,0 34,24 0,24')
  expect(straighten(loop)).toEqual(loop)
})

it('distance to a route is to its nearest line', () => {
  const r = routeEdges([box('a', 0, 0, 100, 50), box('b', 400, 0, 100, 50)], [spec(null)], false)[0] as Route
  expect(distance(r, { x: 250, y: 35 })).toBeCloseTo(10)
  expect(distance({ ...r, pts: [] }, { x: 0, y: 0 })).toBe(Infinity)
})
