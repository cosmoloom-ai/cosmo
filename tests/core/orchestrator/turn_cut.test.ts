import { addAgent, addEnded, eventually, itemsOf, open, runOf, sessionsOf, settle, stateOf, withTranscript } from './bench'
import { describe, expect, it } from 'vitest'
import { workspace_trust } from '../../../src/core/config'
import { now } from '../../../src/core/model'
import type { Orchestrator } from '../../../src/core/orchestrator'
import type { Run } from '../../../src/core/orchestrator/run'

const textOf = (run: Run): string | null => (run.next.kind === 'fresh' ? null : run.next.text)
const CHECK = 'check before you repeat it'

describe('an agent that Cosmo’s end cut off', () => {
  /** Two sessions that ran when Cosmo quit: one in a turn, one at rest; and the next Cosmo. */
  async function restarted(): Promise<{ next: Orchestrator; cut: Run; rested: Run; stopped: Run }> {
    const o = await open()
    const agents = [addAgent(o, { state: 'working' }), addAgent(o), addAgent(o, { state: 'working' })]
    for (const { run } of agents) withTranscript(run)
    o.stop(agents[2]!.id)
    await settle()
    await o.shutdown()
    const next = await open(o.workspace.root)
    workspace_trust.setTrusted(o.workspace.root, true)
    const [cut, rested, stopped] = agents.map(({ id }) => runOf(next, id))
    return { next, cut: cut!, rested: rested!, stopped: stopped! }
  }

  it('is told to look before it repeats, when it is to be; one at rest is not', async () => {
    const { next, cut, rested, stopped } = await restarted()
    expect(next.resumeInterrupted({ tell: true })).toBe(2)
    expect(textOf(cut)).toContain(CHECK)
    expect(textOf(rested)).toBe('')
    expect(stateOf(next, stopped.id)).toBe('stopped')
    // The user sees that, and not the words.
    expect(itemsOf(next, cut.id).at(-1)).toMatchObject({ type: 'status', text: expect.stringContaining('told to check') as string })
    for (const run of [cut, rested]) next.stop(run.id)
  })

  it('comes back without a word otherwise', async () => {
    const { next, cut, rested } = await restarted()
    expect(next.resumeInterrupted()).toBe(2)
    expect([textOf(cut), textOf(rested)]).toEqual(['', ''])
    for (const run of [cut, rested]) next.stop(run.id)
  })

  it('is still known as such when the next Cosmo ends before it came back', async () => {
    const { next, cut } = await restarted()
    await next.shutdown()
    const third = await open(next.workspace.root)
    expect(third.reopen(cut.id, { tell: true })).toBe(true)
    expect(textOf(runOf(third, cut.id))).toContain(CHECK)
    third.stop(cut.id)
  })

  it('is told three times in ten minutes at most, and not while it is on a usage limit', async () => {
    const o = await open()
    const run = addEnded(o, 'stopped')
    withTranscript(run)
    const reopened = (): boolean => {
      run.cut = true
      o.reopen(run.id, { tell: true })
      const told = textOf(run) !== ''
      o.stop(run.id)
      return told
    }
    run.limit = { resets_at: null }
    expect(reopened()).toBe(false)
    expect([reopened(), reopened(), reopened(), reopened()]).toEqual([true, true, true, false])
    // Quitting Cosmo does not start the count again.
    await o.shutdown()
    const next = await open(o.workspace.root)
    const again = runOf(next, run.id)
    again.cut = true
    next.reopen(run.id, { tell: true })
    expect(textOf(again)).toBe('')
    next.stop(run.id)
    again.told[0] = now() - 601
    again.cut = true
    next.reopen(run.id, { tell: true })
    expect(textOf(again)).toContain(CHECK)
    next.stop(run.id)
  })

  it('by the end of its core counts as well', async () => {
    const o = await open()
    const [works, rests] = [addAgent(o, { state: 'working' }), addAgent(o)]
    for (const { screen, run } of [works, rests]) {
      withTranscript(run)
      screen.gone = true
      screen.exit(false)
    }
    await eventually(() => [works, rests].map(({ id }) => stateOf(o, id))).toEqual(['stopped', 'stopped'])
    expect([works.run.cut, rests.run.cut]).toEqual([true, false])
  })
})

describe('interrupting a turn', () => {
  it('ends it the agent’s way and leaves the session; what waits is the user’s to send', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    says({ kind: 'permission_asked', request: 'p1', tool: 'Bash', detail: 'ls', held: true })
    o.sendFromChat(id, 'next', false)
    await o.interrupt(id)
    expect(screen.typed).toEqual(['\x1b'])
    screen.show('idle')
    says({ kind: 'interrupted' })
    await eventually(() => stateOf(o, id)).toBe('idle')
    expect(itemsOf(o, id)).toMatchObject([{ type: 'permission_request', state: 'answered' }])
    expect(o.chat(id)).toMatchObject({ queued: ['next'], queue_paused: true })
    // At rest the key would mean something else.
    await o.interrupt(id)
    expect(screen.typed).toEqual(['\x1b'])
    // A new message of the user opens the queue again.
    o.sendFromChat(id, 'go on', false)
    expect(o.chat(id)!.queue_paused).toBe(false)
  })

  it('keeps what waits when the agent tells only afterwards that this turn began', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o)
    o.sendFromChat(id, 'go', false)
    o.sendFromChat(id, 'next', false)
    await o.interrupt(id)
    says({ kind: 'turn_started', text: 'go' })
    expect(o.chat(id)).toMatchObject({ queued: ['next'], queue_paused: true })
    screen.show('idle')
    says({ kind: 'interrupted' })
    await eventually(() => stateOf(o, id)).toBe('idle')
    expect(o.chat(id)!.queued).toEqual(['next'])
    // One the user begins in the terminal is a new turn.
    says({ kind: 'turn_started', text: 'typed there' })
    expect(o.chat(id)!.queue_paused).toBe(false)
  })

  it('presses the keys that agent wants, and says when there are none', async () => {
    const o = await open()
    const [twice, never] = [addAgent(o, { agent: 'opencode', state: 'working' }), addAgent(o, { agent: 'ollama', state: 'working' })]
    await o.interrupt(twice.id)
    expect(twice.screen.typed).toEqual(['\x1b', '\x1b'])
    expect([o.run(twice.id)!.can.interrupt, o.run(never.id)!.can.interrupt]).toEqual([true, false])
    await expect(o.interrupt(never.id)).rejects.toThrow('cannot be interrupted')
    expect(o.chat(never.id)!.queue_paused).toBe(false)
    expect(never.screen.typed).toEqual([])
  })

  it('read late does not end the turn that began since', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    says({ kind: 'turn_started' }, { kind: 'interrupted' })
    screen.show('working')
    sessionsOf(o).wake(runOf(o, id))
    await settle()
    expect(stateOf(o, id)).toBe('working')
  })
})

describe('what an agent can do', () => {
  it('is in its session; the rest is refused with the reason', async () => {
    const o = await open()
    const [claude, own] = [addAgent(o, { state: 'working' }), addAgent(o, { agent: 'ollama', state: 'working' })]
    expect(o.run(claude.id)!.can).toEqual({ steer: true, rewind: true, interrupt: true, switch: true })
    expect(o.run(own.id)!.can).toEqual({ steer: false, rewind: false, interrupt: false, switch: false })
    o.sendFromChat(own.id, 'use tabs', true)
    expect(o.chat(own.id)!.queued).toEqual(['use tabs'])
    expect(() => o.steerQueued(own.id, o.chat(own.id)!.queued_ids[0]!)).toThrow('in the middle of a turn')
    expect(own.screen.typed).toEqual([])
  })
})
