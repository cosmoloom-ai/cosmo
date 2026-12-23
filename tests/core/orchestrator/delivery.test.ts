import { addAgent, addEnded, eventually, itemsOf, open, sessionsOf, settle, stateOf, withTranscript } from './bench'
import { describe, expect, it } from 'vitest'
import * as bus from '../../../src/core/bus'
import type { Orchestrator } from '../../../src/core/orchestrator'
import type { Run } from '../../../src/core/orchestrator/run'

const states = (o: Orchestrator, id: string): [string, string | undefined][] =>
  o.chat(id)!.entries.flatMap(({ item, delivery }) => (item.type === 'user_message' || item.type === 'message' ? [[item.text, delivery]] : []))

/** The time an agent has to show a message is over, and it rests. */
async function waited(o: Orchestrator, run: Run): Promise<void> {
  if (run.proc.sent_at !== null) run.proc.sent_at -= 20_000
  sessionsOf(o).wake(run)
  await eventually(() => run.info.state).toBe('idle')
  run.proc.state_since -= 10_000
  sessionsOf(o).wake(run)
  await settle()
  await settle()
}

describe('a message', () => {
  it('is typed, then accepted when the agent’s record or its hook shows it', async () => {
    const o = await open()
    const [record, hook] = [addAgent(o), addAgent(o)]
    for (const { id } of [record, hook]) {
      o.sendToSession(id, 'go')
      expect(states(o, id)).toEqual([['go', 'typed']])
    }
    record.writes({ kind: 'user_seen', key: 'u1', text: 'go' })
    hook.says({ kind: 'turn_started', text: 'go' })
    expect([record, hook].map(({ id }) => states(o, id))).toEqual([[['go', 'accepted']], [['go', 'accepted']]])
    // The record follows its hook: still one message.
    hook.writes({ kind: 'user_seen', key: 'u1', text: 'go' })
    expect(states(o, hook.id)).toEqual([['go', 'accepted']])
  })

  it('that the agent never shows is not confirmed, and goes again only when the user says so', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o)
    o.sendToSession(id, 'go')
    const { seq } = o.chat(id)!.entries[0]!
    // Not given up yet: nothing may be sent twice.
    o.sendAgain(id, seq)
    await waited(o, run)
    expect(states(o, id)).toEqual([['go', 'unconfirmed']])
    expect(screen.typed).toEqual(['go'])
    o.sendAgain(id, seq)
    o.sendAgain(id, seq)
    expect(screen.typed).toEqual(['go', 'go'])
    expect(states(o, id)).toEqual([['go', 'typed']])
  })

  it('that shows late is accepted after all', async () => {
    const o = await open()
    const { id, run, writes } = addAgent(o)
    o.sendToSession(id, 'go')
    await waited(o, run)
    writes({ kind: 'user_seen', key: 'u1', text: 'go' })
    expect(states(o, id)).toEqual([['go', 'accepted']])
  })

  it('that waits for its agent’s word holds back the next one', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o)
    o.sendToSession(id, 'first')
    o.sendFromChat(id, 'second', false)
    run.proc.sent_at! -= 5000
    sessionsOf(o).wake(run)
    await settle()
    expect(stateOf(o, id)).toBe('working')
    expect(screen.typed).toEqual(['first'])
  })

  it('of an agent that shows none has no such state; nor has a command', async () => {
    const o = await open()
    const [plain, claude] = [addAgent(o, { agent: 'aider' }), addAgent(o)]
    o.sendToSession(plain.id, 'go')
    o.sendToSession(claude.id, '/compact')
    expect([plain, claude].map(({ id }) => states(o, id))).toEqual([[['go', undefined]], [['/compact', undefined]]])
  })

  it('from another agent has it, too', async () => {
    const o = await open()
    const { id } = addAgent(o)
    bus.deliver(o.workspace.store, id, { ...bus.Envelope.new_('send', 'tester', 'tests pass'), to: id })
    sessionsOf(o).wake(sessionsOf(o).need(id))
    await eventually(() => states(o, id)).toEqual([['tests pass', 'typed']])
  })

  it('to an agent that ends without a word of it is not confirmed; it can go again with the next start', async () => {
    const o = await open()
    const { id, screen } = addAgent(o)
    o.sendToSession(id, 'go')
    screen.exit(false)
    await eventually(() => stateOf(o, id)).toBe('failed')
    const { seq, delivery } = o.chat(id)!.entries.find(({ item }) => item.type === 'user_message')!
    expect(delivery).toBe('unconfirmed')
    o.sendAgain(id, seq)
    expect(stateOf(o, id)).toBe('queued')
    expect(states(o, id).map(([text]) => text)).toEqual(['go'])
    o.stop(id)
  })

  it('that Cosmo’s end cut off is not confirmed in the next one', async () => {
    const o = await open()
    const { id, run, writes } = addAgent(o)
    withTranscript(run)
    writes({ kind: 'upsert', key: 'tool:t1', item: { type: 'tool_call', id: 't1', name: 'Bash', input: 'make', output: null, status: 'running' } })
    o.sendToSession(id, 'go')
    await o.shutdown()
    const next = await open(o.workspace.root)
    expect(states(next, id)).toEqual([['go', 'unconfirmed']])
    // Nor does its tool still run.
    expect(itemsOf(next, id)[0]).not.toMatchObject({ status: 'running' })
  })

  it('stays in the chat when its session cannot start again', async () => {
    const o = await open()
    const run = addEnded(o, 'failed')
    const seq = run.chat.push({ type: 'user_message', text: 'go' })
    run.chat.expectEcho('go', seq, true)
    run.chat.giveUpDelivery()
    run.info.cwd = `${o.workspace.root}/gone`
    expect(() => o.sendAgain(run.id, seq)).toThrow('no longer exists')
    expect(states(o, run.id)).toEqual([['go', 'unconfirmed']])
  })
})
