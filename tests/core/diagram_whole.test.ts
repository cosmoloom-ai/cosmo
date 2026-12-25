import { describe, expect, it } from 'vitest'
import { Diagram } from '../../src/core/diagrams/model'
import { amount, numberTicks } from '../../src/core/diagrams/whole/scale'
import { readChange } from '../../src/core/diagrams/whole/timing'
import { EXAMPLES } from '../fixtures/diagram_examples'
import { scene } from './util/diagram'

const example = (title: string): Diagram => EXAMPLES.find((d) => d.title === title)!

it('a change is read from words, and one without a time is none', () => {
  expect([readChange('0 Idle'), readChange('4.5: Very busy'), readChange('Busy')]).toEqual([{ at: 0, state: 'Idle' }, { at: 4.5, state: 'Very busy' }, null])
})

describe('an axis', () => {
  it('has round numbers around its values, never too many', () => {
    expect(numberTicks(0, 220, 5).map((t) => t.at)).toEqual([0, 50, 100, 150, 200, 250])
    expect(numberTicks(-3, 9, 5).map((t) => t.at)).toEqual([-5, -2.5, 0, 2.5, 5, 7.5, 10])
    expect(numberTicks(4, 4, 5).length).toBeGreaterThan(1)
    for (const [from, to] of [[0, 1], [0, 0], [0, 1e9], [1e-6, 2e-6], [-50, -10]]) expect(numberTicks(from!, to!, 5).length).toBeLessThan(9)
  })

  it('writes large numbers short', () => {
    expect([0, 9.25, 1234, 12_500, 1_200_000, -40_000].map(amount)).toEqual(['0', '9.25', '1234', '12.5k', '1.2M', '-40k'])
  })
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
