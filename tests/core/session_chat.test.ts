import { describe, expect, it } from 'vitest'
import './util/session'
import { Chat, MAX_ENTRIES } from '../../src/core/session/chat'
import { askItem } from '../../src/core/session/messages'
import type { ChatItem, ChatOp, ContextUsage } from '../../src/core/session/types'
import { within } from '../limits'

const reply = (key: string | null, text: string): ChatOp => ({ kind: 'upsert', key, item: { type: 'agent_text', text } })
const seen = (key: string, text: string): ChatOp => ({ kind: 'user_seen', key, text })
const call = (id: string): ChatOp => ({ kind: 'upsert', key: `tool:${id}`, item: { type: 'tool_call', id, name: 'Bash', input: 'ls', output: null, status: 'running' } })
const reloaded = (chat: Chat): Chat => Chat.from(JSON.parse(JSON.stringify(chat)))
const items = (chat: Chat): ChatItem[] => chat.entries().map((e) => e.item)
const usage = (some: Partial<ContextUsage>): ContextUsage => ({ model: '', input: 0, cache_read: 0, cache_write: 0, output: 0, window: 0, ...some })

describe('entries', () => {
  it('shows what Cosmo typed once and keys keep records apart', () => {
    const chat = new Chat()
    chat.userMessage('Fix the  login\nbug')
    chat.expectEcho('Read the Cosmo task brief at /x.md and follow it.')
    chat.apply([
      seen('c:u1', 'Read the Cosmo task brief at /x.md and follow it.'),
      seen('c:u2', 'Fix the login bug'),
      call('t1'),
      { kind: 'tool_result', id: 't1', output: 'a\nb', ok: true }
    ])
    expect(chat.entries()).toHaveLength(2)
    // The same records again add nothing.
    chat.apply([seen('c:u1', 'Read the Cosmo task brief at /x.md and follow it.'), seen('c:u2', 'Fix the login bug')])
    expect(chat.entries()).toHaveLength(2)
    expect(items(chat)[1]).toMatchObject({ output: 'a\nb', status: 'ok' })
    // A message the agent got some other way is shown.
    chat.apply([seen('c:u3', 'typed in the terminal')])
    expect(chat.entries()).toHaveLength(3)
  })

  it('shows an error once, whether the agent’s record or its hook tells it first', () => {
    const told = (key: string): ChatOp => ({ kind: 'upsert', key, item: { type: 'error', text: 'Overloaded' } })
    const chat = new Chat()
    chat.failed('Overloaded')
    chat.apply([told('a')])
    chat.apply([told('a')])
    chat.push({ type: 'user_message', text: 'again' })
    chat.apply([told('b')])
    chat.failed('Overloaded')
    expect(items(chat).map(({ type }) => type)).toEqual(['error', 'user_message', 'error'])
  })

  it('keeps a finished tool call finished when its record is read again', () => {
    const chat = new Chat()
    chat.apply([call('t1'), { kind: 'tool_result', id: 't1', output: 'done', ok: false }])
    chat.apply([call('t1')])
    expect(items(chat)[0]).toMatchObject({ output: 'done', status: 'error' })
  })

  it('settles a permission card once', () => {
    const chat = new Chat()
    chat.push({ type: 'permission_request', id: 'p1', tool: 'Bash', detail: 'rm x', state: 'pending' })
    expect(chat.openPermissions()).toMatchObject([{ id: 'p1', tool: 'Bash', state: 'pending' }])
    // Answered, but the agent has not taken it yet.
    expect(chat.setPermission('p1', 'allowing')).toBe(true)
    expect(chat.hasPendingPermission()).toBe(false)
    expect(reloaded(chat).openPermissions()).toMatchObject([{ id: 'p1', state: 'allowing' }])
    expect(chat.setPermission('p1', 'allowed')).toBe(true)
    expect(chat.setPermission('p1', 'denied')).toBe(false)
    expect(chat.hasPendingPermission()).toBe(false)
  })

  it('makes cards of questions and settles each once', () => {
    const chat = new Chat()
    chat.push(askItem('i1', 'Which accent?\n- Theme accent\n- Fixed palette', false))
    chat.push(askItem('i2', 'Run `cargo test -p a`?', true))
    expect(items(chat)[0]).toMatchObject({ text: 'Which accent?', options: ['Theme accent', 'Fixed palette'], command: null })
    expect(items(chat)[1]).toMatchObject({ command: 'cargo test -p a', approval: true })
    expect(chat.pendingAsks()).toEqual(['i1', 'i2'])
    expect(chat.setAsk('i1', 'answered', 'Theme accent')).toBe(true)
    expect(chat.setAsk('i1', 'answered', 'again')).toBe(false)
    chat.settleAll('expired')
    expect(chat.pendingAsks()).toEqual([])
    expect(items(chat)[0]).toMatchObject({ reply: 'Theme accent', state: 'answered' })
  })

  it('knows the latest plan, the prompts sent and the context in use', () => {
    const chat = new Chat()
    chat.push({ type: 'plan', steps: [{ text: 'a', status: 'completed' }, { text: 'b', status: 'pending' }] })
    chat.push({ type: 'agent_text', text: 'ok' })
    expect(chat.latestPlan()).toHaveLength(2)
    for (const text of ['a', 'b', 'b']) chat.userMessage(text)
    expect(chat.sentPrompts()).toEqual(['a', 'b'])
    const before = chat.revision()
    const used = usage({ model: 'claude-opus-4-5', input: 10, cache_read: 49_990 })
    chat.apply([{ kind: 'usage', value: used }])
    expect(chat.revision()).toBeGreaterThan(before)
    expect(chat.usage()).toEqual(used)
  })
})

describe('changes', () => {
  it('tells a view which entries are new or changed', () => {
    const chat = new Chat()
    const told: number[] = []
    chat.on('change', (revision) => told.push(revision))
    chat.apply([reply('a', 'one'), call('t1'), reply('b', 'two')])
    expect(told).toHaveLength(1)
    const shown = chat.revision()
    chat.apply([reply('a', 'one'), reply('b', 'two')])
    expect(told).toHaveLength(1)
    chat.apply([{ kind: 'tool_result', id: 't1', output: 'x', ok: true }, reply('c', 'three')])
    const change = chat.changesSince(shown)
    expect(change).toMatchObject({ reset: false, first_seq: 0, revision: chat.revision() })
    expect(change.entries.map((e) => e.key)).toEqual(['tool:t1', 'c'])
    expect(chat.changesSince(0).entries).toHaveLength(4)
    // Cut (a rewind): the view starts anew.
    const late = chat.revision()
    chat.truncate(1)
    expect(chat.changesSince(late)).toMatchObject({ reset: true, entries: [{ key: 'a' }] })
  })

  it('trims a long chat in one go now and then, and keeps its echoes and keys', () => {
    const chat = new Chat()
    chat.userMessage('first prompt')
    let n = 0
    const add = (): void => chat.apply([reply(`k${n}`, String(n++))])
    while (n < MAX_ENTRIES) add()
    chat.userMessage('second prompt')
    // Over the limit, but not by a tenth yet: nothing went.
    expect(chat.entries()).toHaveLength(MAX_ENTRIES + 2)
    let trims = 0
    for (let last = chat.entries().length; n < MAX_ENTRIES + 1700; last = chat.entries().length) {
      add()
      if (chat.entries().length < last) {
        trims++
        expect(last).toBe(5500)
        expect(chat.entries()).toHaveLength(MAX_ENTRIES)
      }
    }
    expect(trims).toBe(3)
    expect(chat.changesSince(1).first_seq).toBe(chat.entries()[0]!.seq)
    // The agent's copies of both prompts are not shown again, also not the one whose entry is gone.
    const count = chat.entries().length
    chat.apply([seen('u1', 'first prompt'), seen('u2', 'second prompt')])
    expect(chat.entries()).toHaveLength(count)
    expect(chat.entries().find((e) => e.item.type === 'user_message' && e.item.text === 'second prompt')?.key).toBe('u2')
    // Keys still find their entries, which have moved.
    const last = `k${n - 1}`
    chat.apply([reply(last, 'changed')])
    expect(chat.entries()).toHaveLength(count)
    expect(chat.entries().at(-1)).toMatchObject({ key: last, item: { text: 'changed' } })
  })

  it('stays quick with a very long chat', () => {
    const chat = new Chat()
    const began = performance.now()
    for (let i = 0; i < 100_000; i++) chat.apply([reply(`k${i}`, 'text')])
    // A trim or an index built anew with every message would take minutes.
    expect(performance.now() - began).toBeLessThan(within(3000))
  })
})

describe('saving', () => {
  it('comes back the same', () => {
    const chat = new Chat()
    chat.apply([
      reply('k', 'hi'), call('t'), { kind: 'title', text: 'Login', custom: true }, { kind: 'usage', value: usage({ model: 'm', input: 3, window: 9 }) },
      { kind: 'upsert', key: 'd', item: { type: 'diff', file: 'a.ts', hunks: [{ header: '@@', lines: [{ kind: 'added', text: 'x' }] }] } },
      { kind: 'upsert', key: 'p', item: { type: 'plan', steps: [{ text: 's', status: 'in_progress' }] } }
    ])
    chat.push(askItem('i1', 'Go?\n- yes\n- no', false))
    chat.push({ type: 'permission_request', id: 'p1', tool: 'Bash', detail: 'rm', state: 'denied' })
    chat.push({ type: 'message', from: 'tester', text: 'hello' })
    chat.push({ type: 'task', id: 'r-2', title: 'Write the tests', agent: 'codex' })
    chat.queue('later')
    chat.setQueuePaused(true)
    const back = reloaded(chat)
    expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(chat)))
    expect(items(back)).toEqual(items(chat))
    expect([back.agentTitle(), back.usage(), back.queuePaused()]).toEqual([['Login', true], chat.usage(), true])
    back.apply([reply('k', 'hi there')])
    expect(back.entries()).toHaveLength(chat.entries().length)
    expect(back.push({ type: 'status', text: 'x' })).toBe(chat.entries().length)
  })

  it('has the fields Cosmo always wrote', () => {
    const chat = new Chat()
    chat.apply([reply('k', 'hi')])
    chat.queue('one')
    chat.setQueuePaused(true)
    const { entries, ...rest } = JSON.parse(JSON.stringify(chat))
    expect(entries).toEqual([{ seq: 0, ts: expect.any(Number), key: 'k', item: { type: 'agent_text', text: 'hi' } }])
    expect(rest).toEqual({ next_seq: 1, skipped: [], queued: [{ id: 1, text: 'one' }], queued_seq: 1, queue_paused: true })
  })

  it('reads what a newer version wrote, without its news', () => {
    const chat = Chat.from({
      next_seq: 9,
      entries: [
        { seq: 1, ts: 5, item: { type: 'hologram', beam: 1 } },
        { seq: 2, ts: 5, item: { type: 'tool_call', id: 't', name: 'Bash', input: 'ls', output: null, status: 'paused' } },
        { seq: 3, ts: 5, item: { type: 'permission_request', id: 'p', tool: 'Bash', detail: 'x', state: 'delegated' } },
        { seq: 4, ts: 5, item: { type: 'plan', steps: [{ text: 'a', status: 'blocked' }] } },
        { seq: 5, ts: 5, item: { type: 'diff', file: 'a', hunks: [{ header: 'h', lines: [{ kind: 'moved', text: 'l' }] }] }, colour: 'red' }
      ]
    })
    expect(chat.entries().map((e) => e.seq)).toEqual([2, 3, 4, 5])
    expect(items(chat)).toMatchObject([{ status: 'ok' }, { state: 'answered' }, { steps: [{ status: 'pending' }] }, { hunks: [{ lines: [{ kind: 'context' }] }] }])
    expect(chat.push({ type: 'status', text: 'next' })).toBe(9)
  })
})

describe('queue', () => {
  const texts = (chat: Chat): string[] => chat.queued().map((q) => q.text)

  it('can be edited, reordered, merged and paused', () => {
    const chat = new Chat()
    const [one, two, three] = ['one', 'two', 'three'].map((text) => chat.queue(text)) as [number, number, number]
    expect(chat.editQueued(two, 'two, edited')).toBe(true)
    expect(chat.moveQueued(three, -2)).toBe(true)
    expect(texts(chat)).toEqual(['three', 'one', 'two, edited'])
    expect(chat.removeQueued(one)).toEqual([1, { id: one, text: 'one' }])
    // An empty edit deletes.
    expect(chat.editQueued(three, '  ')).toBe(true)
    expect(texts(chat)).toEqual(['two, edited'])
    // One that was sent meanwhile is not there to edit.
    expect(chat.editQueued(one, 'gone')).toBe(false)
    chat.queue('four')
    expect(chat.mergeQueued(() => false)).toBe(true)
    expect(texts(chat)).toEqual(['two, edited\n\nfour'])
    chat.setQueuePaused(true)
    const back = reloaded(chat)
    expect(back.queuePaused()).toBe(true)
    expect(back.queued()).toEqual(chat.queued())
    // Nothing waits, nothing is paused.
    chat.takeQueued()
    expect(chat.queuePaused()).toBe(false)
  })

  it('names messages by an id that stays', () => {
    const chat = new Chat()
    const [first, second, third] = ['first', 'second', 'third'].map((text) => chat.queue(text)) as [number, number, number]
    expect(new Set([first, second, third]).size).toBe(3)
    // The agent takes the first one: every place moves up by one.
    expect(chat.takeQueued(1)).toEqual(['first'])
    expect(chat.removeQueued(first)).toBeNull()
    expect(chat.moveQueued(first, 1)).toBe(false)
    expect(chat.editQueued(first, 'x')).toBe(false)
    expect(texts(chat)).toEqual(['second', 'third'])
    expect(chat.removeQueued(third)).toEqual([1, { id: third, text: 'third' }])
    const fourth = chat.queue('fourth')
    expect([chat.moveQueued(second, -1), chat.moveQueued(fourth, 1)]).toEqual([false, false])
    expect(chat.moveQueued(fourth, -5)).toBe(true)
    expect(texts(chat)).toEqual(['fourth', 'second'])
    // Taken out and put back: the same place and id.
    chat.restoreQueued(...chat.removeQueued(second)!)
    expect(chat.queued().map((q) => q.id)).toEqual([fourth, second])
    // No id is given twice, also after the queue was empty and the chat saved; a merged message has a new one.
    chat.takeQueued()
    const back = reloaded(chat)
    const fifth = back.queue('fifth')
    expect(fifth).toBeGreaterThan(Math.max(first, second, third, fourth))
    const sixth = back.queue('sixth')
    expect(back.mergeQueued(() => false)).toBe(true)
    expect([fifth, sixth]).not.toContain(back.queued()[0]!.id)
    expect(back.removeQueued(fifth)).toBeNull()
  })

  it('loads one saved before messages had ids', () => {
    const chat = Chat.from({ entries: [], next_seq: 0, skipped: [], queued: ['one', 'two'], queue_paused: true })
    expect(texts(chat)).toEqual(['one', 'two'])
    expect(chat.queuePaused()).toBe(true)
    const ids = chat.queued().map((q) => q.id)
    expect(new Set(ids).size).toBe(2)
    expect(ids.every((id) => id > 0)).toBe(true)
    // The last one leaves; a new message does not take its id.
    chat.removeQueued(ids[1]!)
    const three = chat.queue('three')
    expect(ids).not.toContain(three)
    chat.removeQueued(ids[0]!)
    expect(JSON.stringify(chat)).toContain(`{"id":${three},"text":"three"}`)
    expect(Chat.from({ entries: [] }).queued()).toEqual([])
  })
})

describe('delivery', () => {
  const states = (chat: Chat): (string | undefined)[] => chat.entries().map((e) => e.delivery)

  it('is saved, and a message shown after a restart is accepted and not shown twice', () => {
    const chat = new Chat()
    for (const text of ['go', 'and then']) chat.expectEcho(text, chat.push({ type: 'user_message', text }), true)
    chat.accepted('go')
    const again = reloaded(chat)
    expect(states(again)).toEqual(['accepted', 'typed'])
    expect(again.awaitsDelivery()).toBe(true)
    again.apply([seen('a', 'go'), seen('b', 'and then')])
    expect(states(again)).toEqual(['accepted', 'accepted'])
    expect(again.awaitsDelivery()).toBe(false)
  })

  it('that was not confirmed can be taken back once', () => {
    const chat = new Chat()
    const seq = chat.push({ type: 'user_message', text: 'go' })
    chat.expectEcho('go', seq, true)
    expect(chat.takeUnconfirmed(seq)).toBeNull()
    chat.giveUpDelivery()
    const again = reloaded(chat)
    expect(states(again)).toEqual(['unconfirmed'])
    expect([again.takeUnconfirmed(seq), again.takeUnconfirmed(seq)]).toEqual(['go', null])
    expect(again.entries()).toEqual([])
  })
})

describe('forks', () => {
  it('copies the talk before a place, without what Cosmo noted', () => {
    const chat = new Chat()
    chat.apply([seen('c:u1:0:u', 'hi'), reply('c:a1:0:t', 'hello')])
    chat.push({ type: 'status', text: 'Resumed the session' })
    chat.apply([reply('x', 'mine'), reply('c:a2:0:t', 'later')])
    const fork = chat.forked(4, (key) => (key.startsWith('c:') ? key.replace('c:', 'c:new-') : null))
    expect(fork.entries().map((e) => e.key)).toEqual(['c:new-u1:0:u', 'c:new-a1:0:t', null])
    expect(chat.entries()).toHaveLength(5)
  })

  it('a rewind drops what came after, its queue and its echoes', () => {
    const chat = new Chat()
    chat.apply([seen('a', 'one'), reply('b', 'two')])
    chat.userMessage('three')
    chat.queue('four')
    chat.truncate(1)
    expect([chat.entries().length, chat.queued().length]).toEqual([1, 0])
    chat.apply([seen('c', 'three')])
    expect(chat.entries()).toHaveLength(2)
    chat.rekey((key) => `${key}2`)
    chat.apply([seen('a2', 'one')])
    expect(chat.entries()).toHaveLength(2)
  })
})
