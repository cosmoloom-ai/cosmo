import { describe, expect, it } from 'vitest'
import { Rect } from '../../src/core/diagrams/geometry'
import { Diagram } from '../../src/core/diagrams/model'
import { scheduleOf } from '../../src/core/diagrams/schedule'
import type { Scene } from '../../src/core/diagrams/scene'
import { readPoint } from '../../src/core/diagrams/whole/chart'
import { spans } from '../../src/core/diagrams/whole/gantt'
import { amount, dateTicks, moment, numberTicks } from '../../src/core/diagrams/whole/scale'
import { readChange } from '../../src/core/diagrams/whole/timing'
import { EXAMPLES } from '../fixtures/diagram_examples'
import { diagram, edge, node, scene } from './util/diagram'

const example = (title: string): Diagram => EXAMPLES.find((d) => d.title === title)!
const texts = (s: Scene): string[] => s.items.flatMap((i) => (i.kind === 'text' ? [i.text] : []))
const day = (text: string): number => Date.parse(text) / 86_400_000

describe('what is read from words', () => {
  it.each([['Jan 12', 'Jan', 12, ''], ['Week 1: 12.5 ms', 'Week 1', 12.5, 'ms'], ['2027 1,250', '2027', 1250, ''], ['Loss -3 %', 'Loss', -3, '%'], ['42', '', 42, '']])('the number in %j', (text, name, value, unit) => {
    expect(readPoint(text)).toEqual({ name, value, unit })
  })

  it('no number is none, and a change without a time neither', () => {
    expect([readPoint('January'), readPoint(''), readChange('Busy')]).toEqual([null, null, null])
    expect([readChange('0 Idle'), readChange('4.5: Very busy')]).toEqual([{ at: 0, state: 'Idle' }, { at: 4.5, state: 'Very busy' }])
  })

  it('days, months, quarters and years', () => {
    expect(moment('2027-01-15')).toEqual({ at: day('2027-01-15'), isDate: true, span: 1 })
    expect(moment('2027-02')).toEqual({ at: day('2027-02-01'), isDate: true, span: 28 })
    expect(moment('2027')).toEqual({ at: day('2027-01-01'), isDate: true, span: 365 })
    expect(moment('2027-Q2')).toEqual({ at: day('2027-04-01'), isDate: true, span: 91 })
    expect(moment('Q4 2027')).toEqual({ at: day('2027-10-01'), isDate: true, span: 92 })
    expect(moment('week 3')).toEqual({ at: 3, isDate: false, span: 0 })
    expect([moment('soon'), moment(null), moment('')]).toEqual([null, null, null])
  })
})

describe('an axis', () => {
  it('has round numbers around its values, never too many', () => {
    expect(numberTicks(0, 220, 5).map((t) => t.at)).toEqual([0, 50, 100, 150, 200, 250])
    expect(numberTicks(-3, 9, 5).map((t) => t.at)).toEqual([-5, -2.5, 0, 2.5, 5, 7.5, 10])
    expect(numberTicks(4, 4, 5).length).toBeGreaterThan(1)
    for (const [from, to] of [[0, 1], [0, 0], [0, 1e9], [1e-6, 2e-6], [-50, -10]]) expect(numberTicks(from!, to!, 5).length).toBeLessThan(9)
  })

  it('has days, weeks, months or years, as there is room', () => {
    const between = (from: string, to: string): string[] => dateTicks(day(from), day(to), 12).map((t) => t.text)
    expect(between('2027-01-04', '2027-01-08')).toEqual(['01-04', '01-05', '01-06', '01-07'])
    expect(between('2027-01-05', '2027-02-05')).toEqual(['01-11', '01-18', '01-25', '02-01'])
    expect(between('2027-01-01', '2027-06-01')).toEqual(['2027-01', '2027-02', '2027-03', '2027-04', '2027-05'])
    expect(between('1991-08-01', '2011-01-01')).toEqual(['1993', '1995', '1997', '1999', '2001', '2003', '2005', '2007', '2009'])
  })

  it('writes large numbers short', () => {
    expect([0, 9.25, 1234, 12_500, 1_200_000, -40_000].map(amount)).toEqual(['0', '9.25', '1234', '12.5k', '1.2M', '-40k'])
  })
})

describe('a plan', () => {
  it('begins each job after what it waits for, or when it says', () => {
    const { of, isDates } = spans(example('Launch'))
    expect(isDates).toBe(true)
    expect(of.get('d')).toEqual({ from: day('2027-01-04'), to: day('2027-01-16') })
    expect(of.get('b')).toEqual({ from: day('2027-01-16'), to: day('2027-02-06') })
    expect(of.get('t')!.from).toBe(of.get('b')!.to)
    expect(of.get('l')).toEqual({ from: of.get('t')!.to, to: of.get('t')!.to })
    expect(of.get('s')!.from).toBe(day('2027-02-10'))
  })

  it('works without dates, and where two wait for each other', () => {
    const d = diagram('gantt', [node('a', 'job', { duration: 3 }), node('b', 'job', { duration: 2 }), node('c', 'job')], [edge('a', 'b', 'after'), edge('b', 'a', 'after'), edge('b', 'c', 'after')])
    const { of, isDates } = spans(d)
    expect(isDates).toBe(false)
    expect(of.get('b')!.to - of.get('b')!.from).toBe(2)
    expect(of.get('c')!.from).toBe(of.get('b')!.to)
    expect(scene(d).boxes.size).toBe(3)
  })

  it('knows the critical path, and says nothing of what nobody has estimated', () => {
    const times = scheduleOf(example('House'))
    expect(times.get('d')).toEqual({ start: 15, end: 35, latestStart: 15, latestEnd: 35, slack: 0 })
    expect(times.get('c')).toEqual({ start: 5, end: 8, latestStart: 32, latestEnd: 35, slack: 27 })
    expect([...times].filter(([, t]) => t.slack === 0).map(([id]) => id).toSorted()).toEqual(['a', 'b', 'd', 'e'])
    expect(times.has('f')).toBe(false)
    expect(scheduleOf(diagram('pert', [node('a', 'pert-task', { duration: 1 }), node('b', 'pert-task', { duration: 1 })], [edge('a', 'b', 'after'), edge('b', 'a', 'after')])).size).toBe(0)
  })
})

describe('a chart', () => {
  it('has columns as high as their numbers, on one ground', () => {
    const s = scene(example('Requests'))
    const columns = s.items.flatMap((i) => (i.kind === 'path' && i.fill?.ink === 's1' ? [i.d] : []))
    expect(columns).toHaveLength(4)
    const heights = columns.map((d) => {
      const ys = [...d.matchAll(/[ML Q]-?[\d.]+ (-?[\d.]+)/g)].map((m) => Number(m[1]))
      return Math.max(...ys) - Math.min(...ys)
    })
    for (const [i, value] of [120, 180, 160, 220].entries()) expect(heights[i]! / heights[0]!).toBeCloseTo(value / 120, 1)
    expect(texts(s)).toEqual(expect.arrayContaining(['Web', 'App', 'Goal', 'Jan', 'Apr', '0', '250']))
  })

  it('writes the parts of a whole in per cent, and a question mark for what nobody knows', () => {
    expect(texts(scene(example('Languages')))).toEqual(expect.arrayContaining(['62 %', '21 %', '17 %']))
    const s = scene(diagram('chart', [node('a', 'slice', { value: '30' }), node('b', 'slice', { value: '10' }), node('c', 'slice', { value: null })]))
    expect(texts(s)).toEqual(expect.arrayContaining(['30 · 75 %', '10 · 25 %', '?']))
  })

  it('keeps the numbers of a line off the line', () => {
    const s = scene(example('Latency'))
    const at = (text: string): number => s.items.flatMap((i) => (i.kind === 'text' && i.text === text ? [i.y] : []))[0]!
    const dots = s.items.flatMap((i) => (i.kind === 'ellipse' ? [Rect.center(i.r).y] : []))
    expect(at('260')).toBeLessThan(dots[2]!)
    expect(at('190')).toBeGreaterThan(dots[1]!)
    expect(at('180')).toBeGreaterThan(dots[3]!)
  })
})

describe('flows', () => {
  const s = scene(example('Energy, TWh'))
  const h = (id: string): number => s.boxes.get(id)!.r.h

  it('are as wide as their amount, and what passes a column passes beside its bars', () => {
    expect(h('gas') / h('coal')).toBeCloseTo(60 / 25, 1)
    expect(h('power') / h('loss')).toBeCloseTo(100 / 20, 1)
    const power = Rect.inflate(s.boxes.get('power')!.r, 2)
    const passing = s.routes[example('Energy, TWh').edges.findIndex((e) => e.source === 'gas' && e.target === 'home')]!.pts
    expect(passing.length).toBeGreaterThan(10)
    expect(passing.filter((p) => Rect.contains(power, p.x, p.y))).toEqual([])
  })

  it('say what is not known', () => {
    expect(texts(scene(diagram('sankey', [node('a', 'stage'), node('b', 'stage')], [edge('a', 'b', 'amount')])))).toEqual(expect.arrayContaining(['?']))
  })
})

it('a table of duties has a letter where a duty meets a position', () => {
  const s = scene(example('Release'))
  const letters = texts(s).filter((text) => /^[RACI]$/.test(text))
  expect(letters.toSorted().join('')).toBe('AAACIRRR')
  expect(texts(s)).toEqual(expect.arrayContaining(['Write the notes', 'Product manager']))
  const [duty, position] = [s.boxes.get('d2')!.r, s.boxes.get('p2')!.r]
  const both = s.items.filter((i) => i.kind === 'text' && /^[RA]$/.test(i.text) && i.y > duty.y && i.y < Rect.bottom(duty) && i.x > position.x && i.x < Rect.right(position))
  expect(both).toHaveLength(2)
})

it('what sets share stands inside all of them and in no other', () => {
  const d = example('Skills')
  const s = scene(d)
  const circles = s.items.flatMap((i) => (i.kind === 'path' ? [Rect.bounds([...i.d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)(?=[A-Z]|$)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), w: 0, h: 0 })))!] : []))
  const isIn = (set: string, id: string): boolean => {
    const [circle, at] = [circles['dcb'.indexOf(set)]!, Rect.center(s.boxes.get(id)!.r)]
    return Math.hypot(at.x - Rect.center(circle).x, at.y - Rect.center(circle).y) < Math.max(circle.w, circle.h) / 2
  }
  for (const n of d.nodes.filter((one) => one.type === 'shared')) expect(['d', 'c', 'b'].filter((set) => isIn(set, n.id)), n.label).toEqual(n.data.sets!.toSorted((a, b) => 'dcb'.indexOf(a) - 'dcb'.indexOf(b)))
})

it('a fishbone has its groups on both sides, and shows causes that lead nowhere and a second effect too', () => {
  const s = scene(example('Late trains'))
  const spine = Rect.center(s.boxes.get('x')!.r).y
  expect(['g1', 'g2', 'g3', 'g4'].map((id) => Math.sign(Rect.center(s.boxes.get(id)!.r).y - spine))).toEqual([-1, 1, -1, 1])
  expect(scene(diagram('fishbone', [node('x', 'effect'), node('y', 'effect'), node('a', 'cause')])).boxes.size).toBe(3)
})

it('the states of a lifeline lie in the order they are named, its changes at their times', () => {
  const d = example('Door, seconds')
  const s = scene(d)
  const line = s.routes[0]!.pts
  expect(line[0]!.x).toBeCloseTo(line.at(-1)!.x)
  expect(line.at(-1)!.y).toBeGreaterThan(line[0]!.y)
  const y = (text: string): number => s.items.flatMap((i) => (i.kind === 'text' && i.text === text ? [i.y] : []))[0]!
  expect(y('open')).toBeLessThan(y('moving'))
  expect(y('moving')).toBeLessThan(y('closed'))
})

it('a time line puts what happened where it was, periods in their rows', () => {
  const s = scene(example('Web'))
  const x = (id: string): number => s.boxes.get(id)!.r.x
  expect(x('p1')).toBeLessThan(x('p2'))
  expect(x('p2')).toBeLessThan(x('p3'))
  const y = (id: string): number => s.boxes.get(id)!.r.y
  expect(y('p1')).toBeLessThan(y('p2'))
  expect(Rect.intersects(s.boxes.get('p2')!.r, s.boxes.get('p3')!.r)).toBe(false)
  // without any date they stand in the order they are written
  const plain = scene(diagram('timeline', ['a', 'b', 'c'].map((id) => node(id, 'event'))))
  expect(['a', 'b', 'c'].map((id) => plain.boxes.get(id)!.r.x)).toEqual(['a', 'b', 'c'].map((id) => plain.boxes.get(id)!.r.x).toSorted((a, b) => a - b))
})
