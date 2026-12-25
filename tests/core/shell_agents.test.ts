import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Foreground, Found } from '../../src/core/foreground'
import { kindOf, ShellAgents } from '../../src/core/shell_agents'
import { Shell } from '../../src/core/shells/shell'
import type { TermSession } from '../../src/core/term'
import { FakeSession } from './fake_term'

/** What each shell runs, by its process id. */
const running = vi.hoisted(() => new Map<number, object>())
const probe = vi.hoisted(() => vi.fn(async (pids: number[]) => new Map(pids.map((pid) => [pid, running.get(pid) ?? { kind: 'shell' }]))))
vi.mock('../../src/core/term', async () => (await import('./fake_term')).term)
vi.mock('../../src/core/foreground', async (original) => ({ ...(await original<object>()), probe }))

const agent = (value: Partial<Found> = {}): Foreground => ({ kind: 'agent', value: { agent: 'claude', process: 'claude', pid: 9, hinted: false, ...value } })

let agents: ShellAgents
let events: string[]
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  running.clear()
  probe.mockClear()
  agents = new ShellAgents()
  events = []
  agents.on('change', (id) => events.push(id))
  agents.on('notice', (notice) => events.push(`${notice.run_id} ${notice.kind}`))
})
afterEach(() => vi.useRealTimers())

const follow = (id: string, pid: number): FakeSession => {
  const session = new FakeSession(id, [], pid)
  agents.follow(new Shell({ id, n: 1, cwd: '/work' }), session as unknown as TermSession)
  return session
}
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

it('labels are those of the catalogue', () => {
  expect([kindOf('claude'), kindOf('agy'), kindOf('qodercli'), kindOf('my-own-bot')]).toEqual(['claude_code', 'antigravity', 'qoder', null])
})

describe('an agent started by hand', () => {
  it('is found, followed and let go', async () => {
    const session = follow('t1', 1)
    await pass(2_000)
    expect([agents.get('t1'), agents.level('t1'), agents.run('t1'), events]).toEqual([null, null, null, []])

    running.set(1, agent())
    session.activity = ['working', true]
    session.print('claude')
    await pass(600)
    expect(agents.get('t1')).toMatchObject({ label: 'claude', kind: 'claude_code', state: 'working', process: 'claude', reporter: null, cwd: '/work' })
    expect(session.rules?.agent).toBe('claude')
    expect(agents.run('t1')).toMatchObject({ agent: 'claude_code', title: 'claude', cwd: '/work', state: 'working' })

    agents.setViewing(null, true)
    session.activity = ['blocked', true]
    session.print('?')
    await pass(200)
    expect(agents.level('t1')).toBe('needs_you')
    session.activity = ['idle', true]
    session.print('done')
    await pass(200)
    expect([agents.level('t1'), agents.isUnseen('t1')]).toEqual(['unseen', true])
    agents.setViewing('t1', true)
    expect(agents.level('t1')).toBe('done')
    expect(events).toEqual(['t1', 't1', 't1 needs_you', 't1', 't1 finished', 't1'])

    running.delete(1)
    session.print('$ ')
    await pass(2_000)
    expect([agents.get('t1'), session.rules]).toEqual([null, null])
  })

  it('that reports itself is believed until its shell is back', async () => {
    const session = follow('t1', 1)
    running.set(1, { kind: 'other' })
    await pass(2_000)
    session.activity = ['blocked', true]
    session.withReports((reports) => reports.report('my-hook', 'my-bot', 'blocked', 'approve?', 's1', 1, null))
    await pass(200)
    expect(agents.get('t1')).toMatchObject({ label: 'my-bot', kind: null, state: 'waiting', reporter: 'my-hook', message: 'approve?', session_id: 's1', process: null })
    // Not one of the catalogue: no session to show.
    expect(agents.run('t1')).toBeNull()
    running.set(1, { kind: 'shell' })
    session.print('$ ')
    await pass(2_000)
    expect([agents.get('t1'), session.reports().authority()]).toEqual([null, null])
  })

  it('that reports itself as soon as it starts is not taken for the shell seen before it', async () => {
    const session = follow('t1', 1)
    await pass(2_000)
    const report = (seq: number): boolean => session.withReports((reports) => reports.report('my-hook', 'my-bot', 'working', null, 's1', seq, null))
    session.activity = ['working', true]
    running.set(1, { kind: 'other' })
    expect(report(1)).toBe(true)
    await pass(200)
    expect(agents.get('t1')).toMatchObject({ label: 'my-bot', state: 'working', session_id: 's1' })
    await pass(3_000)
    expect(agents.get('t1')).toMatchObject({ label: 'my-bot' })
    // A word that comes when it is gone already does not bring it back for long.
    running.delete(1)
    session.print('$ ')
    await pass(2_000)
    report(2)
    await pass(3_000)
    expect([agents.get('t1'), session.reports().authority()]).toEqual([null, null])
  })

  it('works no longer when only its output said so and stopped', async () => {
    const session = follow('t1', 1)
    running.set(1, agent({ agent: 'my-bot' }))
    session.activity = ['working', false]
    session.print('...')
    await pass(1_000)
    expect(agents.get('t1')?.state).toBe('working')
    session.activity = ['idle', false]
    await pass(3_000)
    expect(agents.get('t1')?.state).toBe('idle')
  })
})

describe('the processes', () => {
  it('are not looked at while nothing is printed', async () => {
    const [session] = [follow('t1', 1), follow('t2', 2)]
    await pass(5_000)
    const looks = probe.mock.calls.length
    expect(probe.mock.calls[0]).toEqual([[1, 2]])
    await pass(3_600_000)
    expect([probe.mock.calls.length, vi.getTimerCount()]).toEqual([looks, 0])
    // The last look is late enough to see what the last output meant.
    session.print()
    await pass(1_300)
    const before = probe.mock.calls.length
    await pass(60_000)
    expect(probe.mock.calls.length).toBeGreaterThan(before)
  })

  it('are looked at less often when that finds nothing new', async () => {
    const session = follow('t1', 1)
    for (let i = 0; i < 300; i++) {
      session.print()
      await pass(100)
    }
    // Thirty seconds of output.
    expect(probe.mock.calls.length).toBeGreaterThan(15)
    expect(probe.mock.calls.length).toBeLessThan(25)
  })

  it('of a terminal that is gone say nothing', async () => {
    const session = follow('t1', 1)
    running.set(1, agent())
    await pass(499)
    const { promise, resolve } = Promise.withResolvers<Map<number, object>>()
    probe.mockReturnValueOnce(promise)
    await pass(1)
    agents.leave('t1')
    resolve(new Map([[1, agent()]]))
    await pass(10_000)
    session.print()
    await pass(10_000)
    expect([agents.get('t1'), events, probe.mock.calls.length, vi.getTimerCount()]).toEqual([null, [], 1, 0])
  })
})
