import { describe, expect, it } from 'vitest'
import { Kind } from '../../src/core/diagrams/kinds'
import { arrangeAll, arrangeForView, boxOf, fitFrames, issues, placeMissing } from '../../src/core/diagrams/layout'
import { isotonic } from '../../src/core/diagrams/layout/coordinates'
import { Diagram, type Pos } from '../../src/core/diagrams/model'
import { diagram, edge, fixture, node, sample, scene, unreadable } from './util/diagram'

const at = (d: Diagram, id: string): Pos => Diagram.node(d, id)!.position!
const none = { overlaps: [], misfit: [] }

describe('arranging everything', () => {
  it('puts boxes in the order of their edges, also when these run in a circle', () => {
    const d = arrangeAll(diagram('c4-container', ['a', 'b', 'c'].map((id) => node(id, 'container')), [edge('a', 'b', 'uses'), edge('b', 'c', 'uses'), edge('c', 'a', 'uses')]))
    expect(at(d, 'a').y).toBeLessThan(at(d, 'b').y)
    expect(at(d, 'b').y).toBeLessThan(at(d, 'c').y)
    expect(issues(d)).toEqual(none)
  })

  it('keeps members in their frames, frames in their frames, and everything else outside', () => {
    const services = Array.from({ length: 7 }, (_, i) => node(`s${i}`, 'service'))
    const frames = [node('vpc', 'zone', { contains: ['s0', 's1', 'subnet'] }), node('subnet', 'zone', { contains: ['s2', 's6'] }), node('edge', 'zone', { contains: ['s3', 's4'] }), node('empty', 'zone')]
    const d = arrangeAll(diagram('high-level', [...services, ...frames], [edge('s0', 's3', 'uses'), edge('s3', 's5', 'uses'), edge('s1', 's2', 'uses'), edge('s5', 's0', 'uses')]))
    expect(unreadable(d)).toEqual([])
  })

  it.each(Kind.all())('%s: the same drawing every time, whatever was drawn before', (kind) => {
    const first = JSON.stringify(scene(arrangeAll(sample(kind))))
    scene(arrangeAll(sample('high-level', 30, 50)))
    expect(JSON.stringify(scene(arrangeAll(sample(kind))))).toBe(first)
  })

  it('leaves the diagram it was given as it was', () => {
    const d = fixture('containers')
    const before = structuredClone(d)
    arrangeAll(d)
    arrangeForView(d)
    scene(d)
    expect(d).toEqual(before)
  })

  it('lays out nothing, one box, and boxes without edges', () => {
    expect(arrangeAll(Diagram.default()).nodes).toEqual([])
    for (const n of [1, 40]) {
      const d = arrangeAll(diagram('high-level', Array.from({ length: n }, (_, i) => node(`s${i}`, 'service'))))
      expect(issues(d)).toEqual(none)
    }
  })
})

describe('what the editor shows for a file', () => {
  it('keeps the places someone set', () => {
    const d = fixture('data-flow-placed')
    const [view, mode] = arrangeForView(d)
    expect(mode).toBe('none')
    expect(view.nodes.map((n) => n.position)).toEqual(d.nodes.map((n) => n.position))
  })

  it('arranges boxes that lie on each other, without touching the file', () => {
    const d = diagram('c4-container', [node('a', 'container', {}, { position: { x: 0, y: 0 } }), node('b', 'container', {}, { position: { x: 10, y: 10 } })])
    const [view, mode] = arrangeForView(d)
    expect(mode).toBe('full')
    expect(issues(view)).toEqual(none)
    expect(at(d, 'b')).toEqual({ x: 10, y: 10 })
  })

  it('fits a frame around members that stick out of it, and moves nothing else', () => {
    const d = arrangeAll(diagram('high-level', [node('z', 'zone', { contains: ['a', 'b'] }), node('a', 'service'), node('b', 'service'), node('c', 'service')], [edge('a', 'b', 'uses'), edge('b', 'c', 'uses')]))
    d.nodes[0]!.data.size = { w: 120, h: 90 }
    const [view, mode] = arrangeForView(d)
    expect(mode).toBe('frames')
    expect(issues(view)).toEqual(none)
    for (const id of ['a', 'b', 'c']) expect(at(view, id)).toEqual(at(d, id))
  })

  it('places new boxes beside the drawing and leaves the others where they are', () => {
    const d = arrangeAll(sample('microservice'))
    const kept = new Map(d.nodes.map((n) => [n.id, n.position]))
    d.nodes.push(node('new', 'service'), node('newer', 'service'))
    d.edges.push(edge('new', 'newer', 'request'), edge('n0', 'new', 'request'))
    const placed = placeMissing(d)
    for (const [id, position] of kept) expect(at(placed, id), id).toEqual(position)
    expect(issues(placed)).toEqual(none)
  })

  it('places a new member of a frame inside it', () => {
    const d = arrangeAll(sample('high-level'))
    const frame = boxOf(Diagram.node(d, 'frame')!)
    d.nodes.push(node('new', 'service'))
    Diagram.node(d, 'frame')!.data.contains!.push('new')
    const placed = placeMissing(d)
    const box = boxOf(Diagram.node(placed, 'new')!)
    const grown = boxOf(Diagram.node(placed, 'frame')!)
    expect(issues(placed).misfit).toEqual([])
    expect(box.x).toBeLessThan(frame.x + frame.w + 300)
    expect(grown.w * grown.h).toBeLessThan(2.5 * frame.w * frame.h)
    expect(at(placed, 'n0')).toEqual(at(d, 'n0'))
  })
})

it('a frame moves with its members when it is fitted again', () => {
  const d = arrangeAll(diagram('high-level', [node('z', 'zone', { contains: ['a'] }), node('a', 'service')]))
  const before = at(d, 'z')
  d.nodes[1]!.position = { x: at(d, 'a').x + 100, y: at(d, 'a').y + 50 }
  fitFrames(d)
  expect(at(d, 'z')).toEqual({ x: before.x + 100, y: before.y + 50 })
})

it('places that must not swap meet in the middle', () => {
  expect([...isotonic([3, 1, 2], [1, 1, 1])]).toEqual([2, 2, 2])
  expect([...isotonic([1, 2, 3], [1, 1, 1])]).toEqual([1, 2, 3])
})
