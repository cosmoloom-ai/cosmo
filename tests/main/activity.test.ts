import { expect, it } from 'vitest'
import type { Entry } from '../../src/core/activity'
import { fold, headOf } from '../../src/main/features/activity'
import { within } from '../limits'

const NOON = new Date(2026, 11, 23, 12).getTime()
const MINUTE = 60_000
/** A line of session `a`, this many minutes before noon. */
const line = (ago: number, kind: Entry['kind'], text = '', run = 'a'): Entry & { root: string } => ({ root: '/shop', ts: NOON - ago * MINUTE, seq: 100 - ago, run, title: 'Cart', agent: 'claude_code', kind, text, from: null, state: null })
const told = (entries: (Entry & { root: string })[]) => fold(entries).map(({ kind, text, count }) => [kind, text, count])

it('tells tools and files of a session one after the other as one line, until something else happened in it', () => {
  expect(told([
    line(1, 'tool', 'Bash npm test'), line(2, 'tool', 'Read b.ts', 'b'), line(3, 'tool', 'Read a.ts'), line(4, 'replied', 'I look.'), line(5, 'tool', 'Read c.ts')
  ])).toEqual([['tool', 'Bash npm test', 2], ['tool', 'Read b.ts', 1], ['replied', 'I look.', 1], ['tool', 'Read c.ts', 1]])
  expect(told(['a', 'b', 'a', 'c', 'd'].map((name, i) => line(i, 'edit', `${name}.ts`)))).toEqual([['edit', 'a.ts, b.ts, c.ts +1', 5]])
  // Much later is another time, and so is the day before.
  expect(told([line(0, 'tool', 'one'), line(11, 'tool', 'two')])).toHaveLength(2)
  const midnight = 12 * 60
  expect(told([line(midnight - 1, 'tool', 'today'), line(midnight + 1, 'tool', 'yesterday')])).toHaveLength(2)
})

it('says a failure and why in one line', () => {
  expect(told([line(0, 'failed'), line(0, 'error', 'Claude Code exited with an error: not signed in'), line(1, 'started')])).toEqual([
    ['failed', 'Claude Code exited with an error: not signed in', 1], ['started', '', 1]
  ])
  // An error it went on after is a line of its own.
  expect(told([line(0, 'replied', 'Fixed.'), line(1, 'error', 'Overloaded')])).toHaveLength(2)
})

it('sends only what is new at the head of the log', () => {
  expect(headOf([], ['b', 'a'])).toBe(0)
  expect(headOf(['b', 'a'], ['c', 'b', 'a'])).toBe(2)
  expect(headOf(['4 tools', 'a'], ['5 tools', 'a'])).toBe(1)
  expect(headOf(['b', 'a'], ['b', 'a'])).toBe(2)
  expect(headOf(['b', 'a'], [])).toBe(0)
})

it('makes the log of a long day fast', () => {
  const entries = Array.from({ length: 20_000 }, (_, i) => line(i / 20, i % 3 ? 'tool' : 'replied', `line ${i}`, `r${i % 40}`))
  const start = performance.now()
  expect(fold(entries)).toHaveLength(1500)
  expect(performance.now() - start).toBeLessThan(within(100))
})
