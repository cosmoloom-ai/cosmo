import { addAgent, eventually, open, runOf, settings, stateOf, withTranscript } from './bench'
import { describe, expect, it } from 'vitest'
import * as inbox from '../../../src/core/inbox'
import type { Run } from '../../../src/core/orchestrator/run'

const MINUTE = 60_000

describe('an agent at rest', () => {
  it('sleeps after the user’s minutes when nobody looks and nothing waits; opening it brings it back', async () => {
    const o = await open(undefined, { ...settings(), hibernate_after_mins: 30 })
    const [away, shown, asks, holds, young, lead] = Array.from({ length: 6 }, () => addAgent(o))
    addAgent(o, { parent: lead!.id, state: 'working' })
    for (const { run } of [away!, shown!, asks!, holds!, young!, lead!]) {
      withTranscript(run)
      run.proc.state_since -= 31 * MINUTE
    }
    young!.run.proc.state_since += 2 * MINUTE
    o.setViewing(shown!.id, true)
    asks!.run.proc.asks.add('i1')
    holds!.run.chat.setQueuePaused(true)
    holds!.run.chat.queue('later')
    o.tick()
    await eventually(() => stateOf(o, away!.id)).toBe('stopped')
    const states = [away, shown, asks, holds, young].map((agent) => stateOf(o, agent!.id))
    expect(states).toEqual(['stopped', 'idle', expect.not.stringMatching('stopped'), 'idle', 'idle'])
    expect(stateOf(o, lead!.id)).not.toBe('stopped')
    expect(o.run(away!.id)).toMatchObject({ hibernated: true, resumable: true })
    expect(o.wantsReopen(away!.id)).toBe(true)

    o.setViewing(away!.id, true)
    expect(o.run(away!.id)).toMatchObject({ hibernated: false, state: 'queued' })
    expect(runOf(o, away!.id).next).toMatchObject({ kind: 'resume', text: '' })
    o.stop(away!.id)
  })

  it('stays when the user wants none to sleep, or it could not resume', async () => {
    const o = await open(undefined, { ...settings(), hibernate_after_mins: 30 })
    const [none, gone] = [addAgent(o), addAgent(o)]
    withTranscript(none.run)
    for (const { run } of [none, gone]) run.proc.state_since -= 1000 * MINUTE
    o.setConfig({ ...settings(), hibernate_after_mins: 0 })
    o.tick()
    o.setConfig({ ...settings(), hibernate_after_mins: 30 })
    none.run.proc.state_since = performance.now()
    o.tick()
    expect([none, gone].map(({ id }) => stateOf(o, id))).toEqual(['idle', 'idle'])
  })

  it('sleeps with its whole folder when the user says so, at work or not', async () => {
    const o = await open()
    const [a, b, lost] = [addAgent(o), addAgent(o, { state: 'working' }), addAgent(o)]
    withTranscript(a.run)
    withTranscript(b.run)
    expect(o.sleepIn(o.workspace.root)).toBe(2)
    expect(o.runs().filter((run) => run.hibernated)).toHaveLength(2)
    expect(o.wantsReopen(lost.id)).toBe(false)
    expect(o.liveCount()).toBe(0)
  })
})

describe('a working agent', () => {
  const calls = { kind: 'upsert', key: 'tool:t1', item: { type: 'tool_call', id: 't1', name: 'Bash', input: 'make', output: null, status: 'running' } } as const
  const longAgo = (run: Run): void => void (run.proc.heard_at = run.proc.state_since -= 60 * MINUTE)

  it('that waits for the model for long is stuck, though its spinner turns; one that waits for a tool is not', async () => {
    const o = await open()
    const { id, run, screen, writes } = addAgent(o, { state: 'working' })
    screen.quiet = 0
    writes(calls)
    longAgo(run)
    o.tick()
    expect(o.run(id)!.stalled).toBeNull()
    writes({ kind: 'tool_result', id: 't1', output: 'built', ok: true })
    o.tick()
    expect(o.run(id)!.stalled).toBeNull()
    longAgo(run)
    o.tick()
    expect(o.run(id)!.stalled).toBe('silent')
  })

  it('that says nothing in a record goes by its screen', async () => {
    const o = await open()
    const [none, mute] = [addAgent(o, { agent: 'copilot', state: 'working' }), addAgent(o, { state: 'working' })]
    for (const { screen } of [none, mute]) screen.quiet = 60 * MINUTE
    none.writes(calls)
    o.tick()
    expect([none, mute].map(({ id }) => o.run(id)!.stalled)).toEqual(['silent', 'silent'])
  })

  it('without output for long, or with one error over and over, is stuck: the user hears once', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { agent: 'copilot', state: 'working' })
    screen.quiet = 60 * MINUTE
    o.tick()
    o.tick()
    expect(o.run(id)!.stalled).toBe('silent')
    expect(inbox.load(o.workspace.store)).toHaveLength(1)
    screen.quiet = 0
    screen.text = Array.from({ length: 6 }, (_, i) => `error: build failed at line ${i}`)
    o.tick()
    expect(o.run(id)!.stalled).toBe('repeating_error')
    expect(inbox.load(o.workspace.store)).toHaveLength(1)
    // It rests: that is no stall, however long.
    says({ kind: 'turn_ended' })
    await eventually(() => stateOf(o, id)).toBe('idle')
    screen.quiet = 60 * MINUTE
    o.tick()
    expect(o.run(id)!.stalled).toBeNull()
  })
})
