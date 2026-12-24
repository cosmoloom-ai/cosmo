import { addAgent, addEnded, eventually, itemsOf, open, runOf, settle, stateOf, withTranscript } from './bench'
import { describe, expect, it } from 'vitest'
import * as bus from '../../../src/core/bus'
import * as inbox from '../../../src/core/inbox'

describe('the composer', () => {
  it('queues while the agent works; what is queued can be changed until it is sent', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    for (const text of ['first', 'second', 'third']) o.sendFromChat(id, text, false)
    const [first, second, third] = o.chat(id)!.queued_ids as [number, number, number]
    expect(o.editQueued(id, second, 'second, edited')).toBe(true)
    expect(o.moveQueued(id, third, -2)).toBe(true)
    expect(o.removeQueued(id, first)).toBe(true)
    expect(o.chat(id)).toMatchObject({ queued: ['third', 'second, edited'], queued_ids: [third, second] })

    // One that the agent cannot take now keeps its place.
    screen.show('blocked', 'Do you want to proceed?')
    expect(() => o.steerQueued(id, third)).toThrow()
    expect(o.chat(id)!.queued_ids).toEqual([third, second])

    says({ kind: 'turn_failed', value: 'API Error' })
    o['sessions'].need(id).chat.mergeQueued(() => false)
    // Controls drawn before the queue changed name messages that are gone: the one now in their place is left alone.
    expect(o.removeQueued(id, first) || o.removeQueued(id, third) || o.moveQueued(id, second, -1) || o.editQueued(id, second, 'late')).toBe(false)
    o.steerQueued(id, third)
    expect(o.chat(id)!.queued).toEqual(['third\n\nsecond, edited'])
    expect(screen.typed).toEqual([])
  })

  it('steers a running turn', async () => {
    const o = await open()
    const { id, screen } = addAgent(o, { state: 'working' })
    o.sendFromChat(id, 'use tabs', true)
    expect(screen.typed).toEqual(['use tabs'])
    o.sendFromChat(id, 'later', false)
    o.sendFromChat(id, 'now', false)
    o.steerQueued(id, o.chat(id)!.queued_ids[1]!)
    expect(screen.typed).toEqual(['use tabs', 'now'])
    expect(o.chat(id)!.queued).toEqual(['later'])
  })

  it('refuses an empty message', async () => {
    const o = await open()
    const { id } = addAgent(o)
    expect(() => o.sendFromChat(id, ' \n', false)).toThrow('message is empty')
    expect(() => o.sendToSession('nobody', 'hi')).toThrow('no longer exists')
  })
})

describe('the queue', () => {
  it('goes in as one message once the agent rests', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    o.sendFromChat(id, 'one', false)
    o.sendFromChat(id, 'two', false)
    says({ kind: 'turn_ended' })
    await eventually(() => screen.typed).toEqual(['one\n\ntwo'])
    expect(o.chat(id)!.queued).toEqual([])
    expect(itemsOf(o, id)).toEqual([{ type: 'user_message', text: 'one\n\ntwo' }])
    expect(stateOf(o, id)).toBe('working')
  })

  it('goes before what is written the moment the agent rests', async () => {
    const o = await open()
    const { id, run, screen } = addAgent(o)
    // The turn is over, and what waited for its end was not handed over yet.
    run.chat.queue('one')
    o.sendFromChat(id, 'two', false)
    expect(screen.typed).toEqual(['one\n\ntwo'])
    expect(o.chat(id)!.queued).toEqual([])
  })

  it('that a failure holds waits for the user, also when the agent ends', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    o.sendFromChat(id, 'one', false)
    says({ kind: 'turn_failed', value: 'API Error' })
    screen.exit(true)
    await eventually(() => stateOf(o, id)).toBe('done')
    expect(o.chat(id)).toMatchObject({ queued: ['one'], queue_paused: true })
  })

  it('shows a message once when the agent’s own record of it comes', async () => {
    const o = await open()
    const { id, writes } = addAgent(o)
    o.sendToSession(id, 'go')
    writes({ kind: 'user_seen', key: 'u1', text: 'go' })
    expect(itemsOf(o, id).filter((item) => item.type === 'user_message')).toHaveLength(1)
  })
})

describe('messages between agents', () => {
  it('are typed into one at rest, several as one prompt', async () => {
    const o = await open()
    const { id, screen, says } = addAgent(o, { state: 'working' })
    const { store } = o.workspace
    for (const body of ['tests pass', 'lint, too']) bus.deliver(store, id, { ...bus.Envelope.new_('send', 'tester', body), to: id })
    says({ kind: 'turn_ended' })
    await eventually(() => screen.typed).toHaveLength(1)
    expect(screen.typed[0]).toBe('<cosmo from="tester" kind="send">\ntests pass\n</cosmo>\n\n<cosmo from="tester" kind="send">\nlint, too\n</cosmo>')
    expect(itemsOf(o, id)).toEqual([
      { type: 'message', from: 'tester', text: 'tests pass' },
      { type: 'message', from: 'tester', text: 'lint, too' }
    ])
  })

  it('reach a session by its title or id, or a group; the user hears when nobody is there', async () => {
    const o = await open()
    const { store } = o.workspace
    const [from, tester, codex, ended] = [
      addAgent(o, { title: 'Cart', state: 'working' }), addAgent(o, { title: 'Tests', state: 'working' }), addAgent(o, { agent: 'codex', state: 'working' }), addEnded(o, 'done', { title: 'Old' })
    ]
    const send = (to: string, body: string): void => bus.post(store, { ...bus.Envelope.new_('send', 'x', body), from_run: from.id, to })
    for (const to of ['tests', tester.id, '@codex', '@nobody-here', 'Old', 'nobody']) send(to, `for ${to}`)
    await eventually(() => inbox.load(store)).toHaveLength(3)
    expect(bus.takeMailbox(store, tester.id)).toMatchObject([{ from: 'Cart', body: 'for tests' }, { body: `for ${tester.id}` }])
    expect(bus.takeMailbox(store, codex.id)).toMatchObject([{ body: 'for @codex' }])
    expect([from, ended].map(({ id }) => bus.hasUnread(store, id))).toEqual([false, false])
    expect(inbox.load(store).map((item) => [item.kind, item.title]).sort()).toEqual([
      ['error', 'Nobody matches @nobody-here'], ['error', 'Unknown recipient: Old'], ['error', 'Unknown recipient: nobody']
    ])
  })
})

describe('a message for many', () => {
  it('reaches every live session and no ended one', async () => {
    const o = await open()
    const [a, b] = [addAgent(o), addAgent(o, { state: 'working' })]
    const ended = addEnded(o, 'done')
    expect(o.broadcast([a.id, b.id, ended.id, 'gone'], 'stop at noon')).toBe(2)
    expect([a, b].map(({ screen }) => screen.typed)).toEqual([['stop at noon'], []])
    expect(o.chat(b.id)!.queued).toEqual(['stop at noon'])
    expect(stateOf(o, ended.id)).toBe('done')
    expect(() => o.broadcast(['gone'], 'x')).toThrow('No sessions are running')
    expect(() => o.broadcast([a.id], ' ')).toThrow('message is empty')
  })

  it('is never typed into a question, nor into a turn that runs: it comes after', async () => {
    const o = await open()
    const [asks, wants, works] = [addAgent(o, { state: 'working' }), addAgent(o, { state: 'working' }), addAgent(o, { state: 'working' })]
    asks.screen.show('blocked', 'Do you want to proceed?', '❯ 1. Yes')
    wants.says({ kind: 'permission_asked', request: 'p1', tool: 'Bash', detail: 'Bash p1', held: true })
    await eventually(() => [asks, wants].map(({ id }) => o.run(id)!.state)).toEqual(['waiting', 'waiting'])
    expect(o.broadcast([asks.id, wants.id, works.id], 'stop at noon')).toBe(3)
    await settle()
    expect([asks, wants, works].map(({ screen }) => screen.typed)).toEqual([[], [], []])
    expect(o.run(asks.id)!.state).toBe('waiting')
    works.says({ kind: 'turn_ended' })
    await eventually(() => works.screen.typed).toEqual(['stop at noon'])
    asks.screen.show('working', '✻ Pondering…')
    await eventually(() => o.run(asks.id)!.state).toBe('working')
    asks.screen.show('idle', '')
    asks.says({ kind: 'turn_ended' })
    await eventually(() => asks.screen.typed).toEqual(['stop at noon'])
  })

})

describe('an ended session', () => {
  it('goes on with a message: its agent resumes the conversation, with all that is queued', async () => {
    const o = await open()
    const run = addEnded(o, 'done')
    withTranscript(run)
    run.chat.queue('waiting')
    run.info.hibernated = true
    o.sendToSession(run.id, 'and this')
    expect(run.next).toEqual({ kind: 'resume', session: run.info.session, text: 'waiting\n\nand this' })
    expect(o.run(run.id)).toMatchObject({ hibernated: false })
    expect(itemsOf(o, run.id).filter((item) => item.type === 'user_message')).toEqual([{ type: 'user_message', text: 'waiting\n\nand this' }])
    o.stop(run.id)
  })

  it('holds what comes while its conversation is being moved', async () => {
    const o = await open()
    const { run, id, screen } = addAgent(o)
    run.changing = true
    o.sendToSession(id, 'wait for it')
    expect(screen.typed).toEqual([])
    expect(o.chat(id)!.queued).toEqual(['wait for it'])
    expect(runOf(o, id).proc).toBe(run.proc)
  })
})
