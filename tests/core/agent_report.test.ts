import './util/sandbox'
import { describe, expect, it } from 'vitest'
import { normalizeAgent, Refused, Reports, ReportState } from '../../src/core/agent_report'

/** Reports of one agent `bot` from `source`. */
const say = (reports: Reports, source: string, state: ReportState, seq: number | null, message: string | null = null) => reports.report(source, 'bot', state, message, null, seq, null)

describe('numbered reports', () => {
  it('only move forward, per source', () => {
    const r = new Reports()
    expect(say(r, 'hook', 'working', 10)).toBe(true)
    expect([say(r, 'hook', 'idle', 9), say(r, 'hook', 'idle', 10), say(r, 'hook', 'idle', null)], 'older, the same, without a number').toEqual([false, false, false])
    expect(r.authority()?.state).toBe('working')
    expect(say(r, 'hook', 'blocked', 11, 'approve deploy')).toBe(true)
    expect(r.authority()?.message).toBe('approve deploy')
    expect([r.release('hook', 'bot', 11), r.release('hook', 'bot', 12)], 'a release needs a newer number too').toEqual([false, true])
    expect(r.authority()).toBeNull()
    expect([say(r, 'hook', 'idle', 12), say(r, 'hook', 'idle', 13)], 'the number survives a release').toEqual([false, true])
  })

  it('are not needed: a source without numbers is always heard', () => {
    const r = new Reports()
    expect([say(r, 'plain', 'working', null), say(r, 'plain', 'idle', null)]).toEqual([true, true])
    expect(r.isNewer('plain', null) && r.isNewer('other', 0)).toBe(true)
  })
})

it('listens to one source at a time', () => {
  const r = new Reports()
  expect([say(r, 'a', 'working', 1), say(r, 'b', 'idle', 1)]).toEqual([true, false])
  expect([r.release('b', 'bot', 2), r.release('a', 'someone-else', 2), r.release(' a ', 'bot', 2)], 'only the holder lets go, for its agent').toEqual([false, false, true])
  expect(say(r, 'b', 'idle', 1)).toBe(true)
  expect([r.shellReturned(), r.authority(), r.sessionId(), r.shellReturned()], 'the shell’s prompt ends an agent that never let go').toEqual([true, null, null, false])
})

it('refuses a report without a source or an agent', () => {
  const kind = (source: string, agent: string): string => {
    try {
      new Reports().report(source, agent, 'working', null, null, null, null)
      return 'taken'
    } catch (error) {
      return error instanceof Refused ? error.kind : 'another error'
    }
  }
  expect([kind('s'.repeat(81), 'pi'), kind('  ', 'pi'), kind('x', ''), kind('s'.repeat(80), 'pi')]).toEqual(['invalid_source', 'invalid_source', 'invalid_agent', 'taken'])
})

it('knows agents by their commands, and drops a report about one that is not running', () => {
  const r = new Reports()
  const about = (agent: string, running: string) => r.report('x', agent, 'working', null, null, null, running)
  expect([about('claude-code', 'codex'), about('Claude-Code', 'claude')]).toEqual([false, true])
  expect(r.authority()?.agent).toBe('claude')
  expect([normalizeAgent('  my-bot '), normalizeAgent(' ')]).toEqual(['my-bot', null])
})

describe('the agent’s session id', () => {
  it('stays when a later report has none', () => {
    const r = new Reports()
    r.report('cosmo:pi', 'pi', 'working', null, 's-1', 1, 'pi')
    r.report('cosmo:pi', 'pi', 'idle', null, null, 2, 'pi')
    expect([r.sessionId(), r.authority()?.state]).toEqual(['s-1', 'idle'])
  })

  it('may come alone, and leaves the state as it is', () => {
    const r = new Reports()
    r.report('cosmo:kimi', 'kimi', 'working', null, null, 1, null)
    expect([r.reportSession('cosmo:kimi', 'kimi', 'abc', 2), r.reportSession('cosmo:kimi', 'kimi', ' ', 3)]).toEqual([true, false])
    expect(r.authority()).toMatchObject({ state: 'working', session_id: 'abc' })
    const nobody = new Reports()
    expect([nobody.reportSession('cosmo:grok', 'grok', 'g-7', null), nobody.authority(), nobody.sessionId()]).toEqual([true, null, 'g-7'])
  })
})

it.each([['done', 'idle'], [' IDLE ', 'idle'], ['busy', 'working'], ['waiting', 'blocked'], ['unknown', 'unknown'], ['nope', null]])('reads the state %j as %s', (word, state) => {
  expect(ReportState.parse(word)).toBe(state)
})
