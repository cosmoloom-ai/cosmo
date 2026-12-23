import { describe, expect, it } from 'vitest'
import { Attention, cycle, Level, Notice, rollup } from '../../src/core/attention'
import { RunInfo, type RunState } from '../../src/core/orchestrator/types'

/** A tracker that saw the session "s" in these states. */
function walk(...states: RunState[]): Attention {
  const attention = new Attention()
  for (const state of states) attention.observe('s', state)
  return attention
}
const kinds = (attention: Attention): string[] => attention.takeNotices().map((n) => n.kind)
const calls = (attention: Attention): { toast: boolean; sound: boolean }[] => attention.takeNotices().map((n) => ({ toast: Notice.toast(n), sound: Notice.sound(n) }))

describe('a turn that ends', () => {
  it('in the background is flagged until the session is opened', () => {
    const a = walk('queued', 'working', 'idle')
    expect(a.isUnseen('s')).toBe(true)
    expect(calls(a)).toEqual([{ toast: true, sound: true }])
    expect(a.takeNotices()).toEqual([])
    expect(a.setViewing('s', true)).toBe(true)
    expect(a.isUnseen('s')).toBe(false)
    expect(a.setViewing('s', true)).toBe(false)
  })

  it('in front of the user is silent', () => {
    const a = walk('working')
    a.setViewing('s', true)
    a.observe('s', 'done')
    expect(a.isUnseen('s')).toBe(false)
    expect(calls(a)).toEqual([{ toast: false, sound: false }])
  })

  it('on screen in a window without the keyboard rings, without a toast', () => {
    const a = walk('working')
    a.setViewing('s', false)
    a.observe('s', 'idle')
    expect(a.isUnseen('s')).toBe(true)
    expect(calls(a)).toEqual([{ toast: false, sound: true }])
    expect(a.setViewing('s', true)).toBe(true)
  })

  it('is not one that was never seen at work', () => {
    const a = new Attention()
    a.observe('found', 'idle')
    for (const state of ['queued', 'idle', 'done'] as const) a.observe('q', state)
    expect([a.isUnseen('found'), a.isUnseen('q')]).toEqual([false, false])
    expect(a.takeNotices()).toEqual([])
  })

  it('stays flagged while the session rests', () => {
    const a = walk('working', 'idle')
    a.observe('s', 'working')
    expect(a.isUnseen('s')).toBe(false)
    a.observe('s', 'idle')
    a.observe('s', 'done')
    expect(a.isUnseen('s')).toBe(true)
    a.observe('s', 'stopped')
    expect(a.isUnseen('s')).toBe(false)
  })
})

it('tells of a question once, and rings also for one on screen', () => {
  const a = walk('working')
  a.setViewing('s', true)
  a.observe('s', 'waiting')
  a.observe('s', 'waiting')
  expect(calls(a)).toEqual([{ toast: false, sound: true }])
  a.setViewing('other', true)
  a.observe('s', 'idle')
  expect(a.isUnseen('s')).toBe(true)
  expect(kinds(a)).toEqual(['finished'])
})

it('forgets a session with its notices', () => {
  const a = walk('working', 'idle')
  a.forget('s')
  expect(a.isUnseen('s')).toBe(false)
  expect(a.takeNotices()).toEqual([])
  a.observe('s', 'idle')
  expect(a.isUnseen('s')).toBe(false)
  expect(a.markSeen('nobody')).toBe(false)
})

describe('urgency', () => {
  it.each<[RunState, boolean, Level]>([
    ['waiting', false, 'needs_you'], ['failed', false, 'error'], ['idle', true, 'unseen'], ['done', true, 'unseen'], ['working', false, 'working'],
    ['waiting_on_agent', false, 'working'], ['queued', false, 'working'], ['idle', false, 'done'], ['done', false, 'done'], ['stopped', false, 'idle']
  ])('of a session that is %s (unseen: %s) is %s', (state, unseen, level) => {
    expect(Level.of(RunInfo.bare('x', state, unseen))).toBe(level)
  })

  it('of a group is that of its most urgent session', () => {
    const run = (state: RunState, unseen = false): RunInfo => RunInfo.bare('x', state, unseen)
    const stuck: RunInfo = { ...run('working'), stalled: 'silent' }
    expect(rollup([])).toBeNull()
    expect(rollup([run('stopped')])).toBe('idle')
    expect(rollup([run('idle'), run('stopped')])).toBe('done')
    expect(rollup([run('idle'), run('working')])).toBe('working')
    expect(rollup([run('working'), run('done', true), run('idle')])).toBe('unseen')
    expect(rollup([run('done', true), stuck])).toBe('error')
    expect(rollup([stuck, run('waiting')])).toBe('needs_you')
  })

  it('is the order "next agent" goes in, round and round', () => {
    const list = [['a', 'done'], ['b', 'working'], ['c', 'needs_you'], ['d', 'unseen'], ['e', 'working']] as const
    const walked: (string | null)[] = []
    for (let at: string | null = null; walked.length < 6; ) walked.push((at = cycle(list, at, true)))
    expect(walked).toEqual(['c', 'd', 'b', 'e', 'a', 'c'])
    expect([cycle(list, null, false), cycle(list, 'c', false), cycle(list, 'gone', true), cycle([], null, true), cycle([], null, false)]).toEqual(['a', 'a', 'c', null, null])
  })
})
