import { expect, it } from 'vitest'
import { daysSince, fillDays, roundUp } from '../../src/renderer/features/usage/usage_chart'

const tokens = (input: number) => ({ input, output: 1, cache_read: 0, cache_write: 0 })

it('shows days without use too, and puts each agent in its own part, those without a colour in the last', () => {
  const days = fillDays([
    { day: '2026-02-28', agent: 'codex', tokens: tokens(9) }, { day: '2026-03-01', agent: 'claude', tokens: tokens(4) }, { day: '2026-03-01', agent: 'codex', tokens: tokens(1) },
    { day: '2026-03-02', agent: 'grok', tokens: tokens(6) }, { day: '2026-03-02', agent: 'kimi', tokens: tokens(2) }, { day: '2026-03-02', agent: 'own:junie', tokens: tokens(3) },
    // Older than the period.
    { day: '2026-01-01', agent: 'claude', tokens: tokens(99) }
  ], 4, new Date(2026, 2, 2, 23, 30))
  expect(days.map(({ date, parts, sum }) => [date.getDate(), ...parts, sum])).toEqual([
    [27, 0, 0, 0, 0, 0, 0, 0], [28, 0, 10, 0, 0, 0, 0, 10], [1, 5, 2, 0, 0, 0, 0, 7], [2, 0, 0, 0, 0, 7, 7, 14]
  ])
})

it('counts the days since the first use alike in the morning and at night', () => {
  for (const hour of [0, 11, 12, 13, 23]) expect(daysSince('2026-11-05', new Date(2026, 11, 25, hour, 59))).toBe(51)
  // Over the changes of the clocks, where there are any.
  for (const hour of [0, 13, 23]) expect(daysSince('2026-03-01', new Date(2026, 10, 30, hour, 30))).toBe(275)
  expect([daysSince(undefined), daysSince('2026-12-25', new Date(2026, 11, 25, 15)), daysSince('2020-01-01', new Date(2026, 11, 25))]).toEqual([7, 7, 365])
})

it('ends its scale at a round number', () => {
  expect([0, 1, 3, 10, 11, 4_200_000].map(roundUp)).toEqual([1, 1, 5, 10, 20, 5_000_000])
})
