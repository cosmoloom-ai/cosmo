import { addAgent, addEnded, eventually, itemsOf, open, runOf, sessionsOf, settings, settle, stateOf, withTranscript, type Agent } from './bench'
import { describe, expect, it } from 'vitest'
import * as bus from '../../../src/core/bus'
import { live_runs, workspace_trust } from '../../../src/core/config'
import { now } from '../../../src/core/model'
import type { Orchestrator } from '../../../src/core/orchestrator'
import * as codex from '../../../src/core/session/codex'
import { Emit } from '../../../src/core/session/emit'
import type { Json } from '../../../src/core/session/json'
import { CONTINUE_MESSAGE } from '../../../src/core/session/limits'

const limit = (inSecs: number | null) => ({ kind: 'usage_limit', value: { window: 'session', resets_at: inSecs === null ? null : now() + inSecs } }) as const
const resets = (o: Orchestrator): (number | null)[] => o.runs().map((run) => run.limit_reset)
/** Its limit reset `secs` ago. */
const wasReset = ({ run }: Pick<Agent, 'run'>, secs = 60): void => {
  run.limit = { resets_at: now() - secs }
  if (run.info.limit_reset !== null) run.info.limit_reset = now() - secs
}

/** A session that stopped on its limit, at rest. */
async function limited(o: Orchestrator, inSecs: number | null = 3600): Promise<Agent> {
  const agent = addAgent(o, { state: 'working' })
  agent.says({ kind: 'turn_ended' }, limit(inSecs))
  agent.screen.show('idle')
  await eventually(() => stateOf(o, agent.id)).toBe('idle')
  await eventually(() => itemsOf(o, agent.id).some((item) => item.type === 'status')).toBe(true)
  return agent
}

/** Long enough at rest to get what waits. */
const rest = async (o: Orchestrator, { run }: Agent): Promise<void> => {
  run.proc.state_since -= 10_000
  sessionsOf(o).wake(run)
  await settle()
  await settle()
}

describe('a usage limit', () => {
  it('holds what waits for the agent, however its turn ended', async () => {
    const o = await open()
    const { store } = o.workspace
    const agent = addAgent(o, { agent: 'codex', state: 'working' })
    const { id, screen, says } = agent
    o.sendFromChat(id, 'next', false)
    bus.deliver(store, id, { ...bus.Envelope.new_('send', 'tester', 'tests pass'), to: id })
    const out = new Emit()
    const payload = { type: 'error', message: "You've hit your usage limit. Try again in 2 hours 5 minutes." }
    codex.record({ type: 'event_msg', timestamp: new Date().toISOString(), payload } as unknown as Json, out, 'k')
    const signals = out.takeSignals()
    // For Codex the turn ended like any other.
    expect(signals.map((signal) => signal.kind)).toEqual(['turn_ended', 'usage_limit'])
    says(...signals)
    screen.show('idle')
    await eventually(() => stateOf(o, id)).toBe('idle')
    await rest(o, agent)
    // What is said now would fail as well.
    o.sendToSession(id, 'are you there?')
    expect(screen.typed).toEqual([])
    expect(o.chat(id)).toMatchObject({ queued: ['next', 'are you there?'], queue_paused: true })
    expect(o.run(id)).toMatchObject({ limited: true })
    expect(bus.hasUnread(store, id)).toBe(true)
  })

  it('lets the queue go when the user says so', async () => {
    const o = await open()
    const agent = await limited(o, null)
    o.sendFromChat(agent.id, 'next', false)
    await rest(o, agent)
    expect(agent.screen.typed).toEqual([])
    o.resumeQueue(agent.id)
    await rest(o, agent)
    expect(agent.screen.typed).toEqual(['next'])
    expect(o.run(agent.id)).toMatchObject({ limited: false, limit_reset: null })
  })

  it('that resets lets the session go on by itself, then what waits', async () => {
    const o = await open()
    const agent = await limited(o)
    const { id, screen } = agent
    o.sendFromChat(id, 'next', false)
    o.tick()
    expect(screen.typed).toEqual([])
    // The provider's clock may be a little behind.
    wasReset(agent, 5)
    o.tick()
    expect(screen.typed).toEqual([])
    wasReset(agent, 31)
    o.tick()
    expect(screen.typed).toEqual([CONTINUE_MESSAGE])
    expect(o.run(id)).toMatchObject({ limited: false, limit_reset: null })
    expect(o.chat(id)).toMatchObject({ queued: ['next'], queue_paused: false })
  })

  it('is left to the user who said so, went on or stopped the session, and after a day', async () => {
    const o = await open()
    const [skips, goesOn, stops, late] = [await limited(o), await limited(o), await limited(o), await limited(o)]
    o.skipContinue(skips.id)
    // The same limit told once more promises nothing new.
    skips.says({ kind: 'usage_limit', value: { window: 'session', resets_at: skips.run.limit!.resets_at } })
    await settle()
    // The user wants no session to go on by itself: the chat promises nothing.
    o.setConfig({ ...settings(), auto_continue_after_limit: false })
    const off = await limited(o)
    expect(itemsOf(o, off.id)).toEqual([{ type: 'status', text: 'Usage limit reached' }])
    expect(resets(o).filter((at) => at !== null)).toHaveLength(3)
    goesOn.says({ kind: 'turn_started' })
    o.stop(stops.id)
    o.sendFromChat(late.id, 'much later', false)
    wasReset(late, 2 * 86_400)
    for (const agent of [skips, off]) wasReset(agent)
    o.tick()
    expect(resets(o)).toEqual([null, null, null, null, null])
    expect([skips, goesOn, stops, late, off].flatMap((agent) => agent.screen.typed)).toEqual([])
    expect(stateOf(o, stops.id)).toBe('stopped')
    // So long after, what waits is the user's to send.
    expect(o.chat(late.id)!.queue_paused).toBe(true)
  })

  it('wakes the sessions of an account one after the other', async () => {
    const o = await open()
    const all = [await limited(o), await limited(o), await limited(o)]
    const typed = (): number[] => all.map(({ screen }) => screen.typed.length)
    all.forEach((agent) => wasReset(agent))
    o.tick()
    o.tick()
    expect(typed()).toEqual([1, 0, 0])
    // It runs into the limit again: the others wait for the new reset.
    all[0]!.says({ kind: 'turn_started' })
    all[0]!.says({ kind: 'turn_ended' }, limit(3600))
    await eventually(() => o.run(all[0]!.id)!.limit_reset).not.toBeNull()
    o.tick()
    expect(typed()).toEqual([1, 0, 0])
    wasReset(all[0]!)
    o.tick()
    expect(typed()).toEqual([2, 0, 0])
    all[0]!.says({ kind: 'turn_started' })
    o.tick()
    expect(typed()).toEqual([2, 0, 0])
    all[0]!.says({ kind: 'turn_ended' })
    all[0]!.screen.show('idle')
    await eventually(() => stateOf(o, all[0]!.id)).toBe('idle')
    o.tick()
    o.tick()
    expect(typed()).toEqual([2, 1, 0])
  })

  it('is remembered by the next Cosmo, which goes on where this one was to', async () => {
    const o = await open()
    const { root } = o.workspace
    const [here, foreign] = [addEnded(o, 'stopped'), addEnded(o, 'stopped')]
    for (const run of [here, foreign]) {
      withTranscript(run)
      run.limit = { resets_at: now() + 3600 }
      run.info.limit_reset = now() + 3600
      run.chat.queue('next')
      sessionsOf(o).setState(run, 'done')
    }
    await settle()
    await o.shutdown()
    // Another installation wrote this one.
    live_runs.set(root, live_runs.get(root).filter((id) => id !== foreign.id))

    const next = await open(root)
    expect(next.run(here.id)).toMatchObject({ limited: true, limit_reset: here.info.limit_reset })
    expect(next.run(foreign.id)).toMatchObject({ limited: true, limit_reset: null })
    wasReset({ run: runOf(next, here.id) })
    next.tick()
    // It would start an agent, and nobody trusts this folder yet.
    expect(stateOf(next, here.id)).toBe('done')
    workspace_trust.setTrusted(root, true)
    next.tick()
    expect(stateOf(next, here.id)).toBe('queued')
    expect(runOf(next, here.id).next).toMatchObject({ text: `next\n\n${CONTINUE_MESSAGE}` })
    next.stop(here.id)
  })
})
