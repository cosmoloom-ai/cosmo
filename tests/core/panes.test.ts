import { describe, expect, it } from 'vitest'
import { MIN_SHARE, Pane, type Rect } from '../../src/core/panes'

const UNIT: Rect = { x: 0, y: 0, w: 1, h: 1 }

function area(p: Pane, id: string): number {
  const [, r] = Pane.rects(p, UNIT).find(([t]) => t === id)!
  return r.w * r.h
}

const children = (p: Pane): Pane[] => ('split' in p.node ? p.node.split.children : [])
const axis = (p: Pane): string | null => ('split' in p.node ? p.node.split.axis : null)

/** a | b | … */
function row(...ids: string[]): Pane {
  const p = Pane.terminal(ids[0]!)
  for (let i = 1; i < ids.length; i++) Pane.split(p, ids[i - 1]!, 'row', ids[i]!)
  return p
}

/** a | (b / c) */
function three(): Pane {
  const p = row('a', 'b')
  Pane.split(p, 'b', 'column', 'c')
  return p
}

describe('split panes', () => {
  it('a same-way split takes the new pane', () => {
    const p = row('a', 'b', 'c')
    expect(axis(p)).toBe('row')
    expect(['a', 'b', 'c'].map((id) => area(p, id))).toEqual([0.5, 0.25, 0.25])
    expect(Pane.split(p, 'c', 'column', 'd')).toBe(true)
    expect(Pane.terminals(p)).toEqual(['a', 'b', 'c', 'd'])
    expect(Pane.pathTo(p, 'd')).toEqual([2, 1])
    expect(Pane.at(p, [2])?.weight, 'the new split keeps the weight c had').toBe(0.5)
    expect(Pane.split(p, 'missing', 'row', 'e')).toBe(false)
    expect(Pane.rects(p, UNIT)[3]).toEqual(['d', { x: 0.75, y: 0.5, w: 0.25, h: 0.5 }])
  })

  it('rectangles tile the whole', () => {
    const p = row('a', 'b', 'c')
    Pane.equalize(p, [])
    const [a, b, c] = Pane.rects(p, { x: 10, y: 5, w: 90, h: 30 }).map(([, r]) => r)
    expect(a!.x).toBe(10)
    expect(a!.x + a!.w).toBeCloseTo(b!.x)
    expect(b!.x + b!.w).toBeCloseTo(c!.x)
    expect(c!.x + c!.w).toBe(100)
  })

  it('closing returns the share and simplifies', () => {
    const p = row('a', 'b')
    Pane.resize(p, [], 0, 0.2)
    Pane.split(p, 'b', 'row', 'c')
    expect(Pane.remove(p, 'c')).toBe(true)
    expect(area(p, 'a')).toBeCloseTo(0.7)
    expect(area(p, 'b'), 'b gets back what c took').toBeCloseTo(0.3)
    Pane.split(p, 'a', 'row', 'd')
    Pane.remove(p, 'a')
    expect(area(p, 'd'), 'the first pane hands its share on').toBeCloseTo(0.7)
    Pane.split(p, 'b', 'column', 'e')
    Pane.remove(p, 'e')
    expect(children(p).every((c) => Pane.id(c) !== null)).toBe(true)
    Pane.remove(p, 'b')
    expect(p).toEqual(Pane.terminal('d'))
    expect(Pane.remove(p, 'd') || Pane.remove(p, 'missing')).toBe(false)
  })

  it('nested same-way splits fold in', () => {
    const p = three()
    Pane.split(p, 'c', 'row', 'x')
    Pane.remove(p, 'b')
    expect([axis(p), children(p).length]).toEqual(['row', 3])
    expect(area(p, 'a')).toBeCloseTo(0.5)
    expect(area(p, 'c')).toBeCloseTo(0.25)
  })

  it('the focus goes to the nearest overlapping pane', () => {
    const p = three()
    const cases = [
      ['a', 'right', 'b'],
      ['c', 'left', 'a'],
      ['b', 'down', 'c'],
      ['c', 'up', 'b'],
      ['a', 'left', null],
      ['b', 'up', null],
      ['zz', 'up', null],
    ] as const
    for (const [from, dir, to] of cases) expect(Pane.neighbor(p, from, dir), `${from} ${dir}`).toBe(to)
    Pane.resize(p, [1], 0, -0.3)
    expect(Pane.neighbor(p, 'a', 'right'), 'c overlaps a the most now').toBe('c')
  })

  it('dividers move between two panes', () => {
    const p = row('a', 'b', 'c')
    expect(Pane.resize(p, [], 1, 0.1)).toBe(true)
    expect(area(p, 'a')).toBe(0.5)
    expect(area(p, 'b')).toBeCloseTo(0.35)
    Pane.resize(p, [], 1, 9)
    expect(area(p, 'c')).toBeCloseTo(MIN_SHARE)
    expect(Pane.resize(p, [], 1, 9), 'already against the edge').toBe(false)
    expect(Pane.resize(p, [], 2, 0.1), 'nothing after the last pane').toBe(false)
    expect(Pane.resize(p, [0], 0, 0.1), 'a leaf has no divider').toBe(false)
    expect(Pane.resize(p, [], 0, NaN)).toBe(false)
  })

  it('swaps, cycles and resizes by keyboard', () => {
    const p = three()
    Pane.resize(p, [], 0, 0.2)
    expect(Pane.swap(p, 'a', 'c')).toBe(true)
    expect(Pane.terminals(p)).toEqual(['c', 'b', 'a'])
    expect(area(p, 'c'), 'the share stays with the place').toBeCloseTo(0.7)
    expect(Pane.swap(p, 'a', 'a') || Pane.swap(p, 'a', 'zz')).toBe(false)
    expect([Pane.cycle(p, 'c', true), Pane.cycle(p, 'a', true), Pane.cycle(p, 'c', false), Pane.cycle(p, 'zz', true)]).toEqual(['b', 'c', 'a', null])
    expect(Pane.resizeToward(p, 'c', 'right', 0.1)).toBe(true)
    expect(area(p, 'c')).toBeCloseTo(0.8)
    expect(Pane.resizeToward(p, 'b', 'right', 0.1), 'no divider on its right: the left one moves').toBe(true)
    expect(area(p, 'c')).toBeGreaterThan(0.8)
    expect(Pane.resizeToward(p, 'c', 'up', 0.1), 'c is in no column').toBe(false)
    Pane.equalizeAll(p)
    expect(area(p, 'a')).toBeCloseTo(0.25)
    expect(Pane.setRatio(p, [], 0, 0.3)).toBe(true)
    expect(area(p, 'c')).toBeCloseTo(0.3)
    Pane.setRatio(p, [], 0, 0)
    expect(area(p, 'c'), 'kept at 0.1').toBeCloseTo(0.1)
    expect(Pane.setRatio(p, [], 1, 0.5)).toBe(false)
  })

  it('layouts keep their shape through JSON', () => {
    const p = three()
    expect(Pane.from(JSON.parse(JSON.stringify(p)))).toEqual(p)
    expect(Pane.from({ node: { terminal: 't1' } }), 'a leaf without a weight weighs one').toEqual(Pane.terminal('t1'))
    expect(Pane.from({ node: { split: { axis: 'diagonal', children: [] } } })).toBeNull()
  })
})
