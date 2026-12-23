import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as bus from '../../src/core/bus'
import { Store } from '../../src/core/store'
import { useTemp } from './util/temp'

const temp = useTemp()
let store: Store
beforeEach(() => void (store = new Store(temp.at('shop'))))

const { Envelope } = bus
const send = (body: string): bus.Envelope => Envelope.new_('send', 'Lead', body)
const inBus = (): string[] => fs.readdirSync(store.busDir()).sort()
const bodies = (messages: readonly bus.Envelope[]): string[] => messages.map((m) => m.body)

it('shows a message to an agent as text, a reply as the word of the user', () => {
  expect(Envelope.render(send(' Do it.\n'))).toBe('<cosmo from="Lead" kind="send">\nDo it.\n</cosmo>')
  expect(Envelope.render(Envelope.new_('reply', 'Inbox', 'yes'))).toBe('<cosmo from="user" kind="reply">\nyes\n</cosmo>')
  const failed = { ...Envelope.new_('done', 'tester', 'no network'), failed: true }
  expect(Envelope.render(failed)).toBe('<cosmo from="tester" kind="done" failed="true">\nno network\n</cosmo>')
  // One from a Cosmo that did not know it.
  expect(Envelope.from({ id: 'm', kind: 'done', body: 'x' }).failed).toBe(false)
})

describe('the outbox', () => {
  it('gives what is new in complete lines, and skips what it cannot read', () => {
    bus.post(store, send('one'))
    const [first, offset] = bus.readOutbox(store, 0)
    expect(bodies(first)).toEqual(['one'])
    expect(offset).toBe(bus.outboxLen(store))
    fs.appendFileSync(path.join(store.busDir(), 'outbox.jsonl'), '{"kind":"dance","body":"of a newer Cosmo"}\nno json\n{"kind":"send","body":"hal')
    const [none, next] = bus.readOutbox(store, offset)
    expect(none).toEqual([])
    expect(next).toBeGreaterThan(offset)
    fs.appendFileSync(path.join(store.busDir(), 'outbox.jsonl'), 'f"}\n')
    expect(bodies(bus.readOutbox(store, next)[0])).toEqual(['half'])
  })

  it('is emptied once large and read, and read from its start then', () => {
    bus.post(store, send('x'.repeat(300 * 1024)))
    const [, offset] = bus.readOutbox(store, 0)
    bus.post(store, send('late'))
    expect(bus.compactOutbox(store, offset)).toBe(offset)
    const [late, end] = bus.readOutbox(store, offset)
    expect(bodies(late)).toEqual(['late'])
    expect(bus.compactOutbox(store, end)).toBe(0)
    expect(bus.outboxLen(store)).toBe(0)
    bus.post(store, send('after'))
    expect(bodies(bus.readOutbox(store, end)[0])).toEqual(['after'])
  })
})

describe('a mailbox', () => {
  it('gives every message once, in order', () => {
    expect(bus.hasUnread(store, 'r-1')).toBe(false)
    expect(bus.takeMailbox(store, 'r-1')).toEqual([])
    bus.deliver(store, 'r-1', send('a'))
    bus.deliver(store, 'r-1', send('b'))
    bus.deliver(store, 'r-2', send('other'))
    expect(bus.hasUnread(store, 'r-1')).toBe(true)
    expect(bodies(bus.takeMailbox(store, 'r-1'))).toEqual(['a', 'b'])
    expect(bus.hasUnread(store, 'r-1')).toBe(false)
    bus.deliver(store, 'r-1', send('c'))
    expect(bodies(bus.takeMailbox(store, 'r-1'))).toEqual(['c'])
  })

  it('stays small, and shows new messages also when it is shorter than what was read of it', () => {
    bus.deliver(store, 'r-1', send('x'.repeat(300 * 1024)))
    expect(bus.takeMailbox(store, 'r-1')).toHaveLength(1)
    const mailbox = path.join(store.busDir(), 'r-1.jsonl')
    expect(fs.statSync(mailbox).size).toBe(0)
    bus.deliver(store, 'r-1', send('short'))
    fs.writeFileSync(path.join(store.busDir(), 'r-1.cursor'), '999999')
    expect(bus.hasUnread(store, 'r-1')).toBe(true)
    expect(bodies(bus.takeMailbox(store, 'r-1'))).toEqual(['short'])
  })

  it('is not touched when there is nothing in it', () => {
    bus.deliver(store, 'r-1', send('a'))
    bus.takeMailbox(store, 'r-1')
    const opened = vi.spyOn(fs, 'openSync')
    expect(bus.takeMailbox(store, 'r-1')).toEqual([])
    expect(bus.takeReply(store, 'r-1', 'm-9')).toBeNull()
    expect(opened.mock.calls.filter(([file]) => String(file).endsWith('.lock'))).toEqual([])
    opened.mockRestore()
  })

  it('gives a reply alone and leaves the others unread', () => {
    const reply = { ...Envelope.new_('reply', 'user', 'yes'), reply_to: 'm-7' }
    bus.deliver(store, 'r-1', send('read before'))
    bus.takeMailbox(store, 'r-1')
    for (const message of [send('before'), reply, send('after')]) bus.deliver(store, 'r-1', message)
    expect(bus.takeReply(store, 'r-1', 'm-8')).toBeNull()
    expect(bus.takeReply(store, 'r-1', 'm-7')).toEqual(reply)
    expect(bus.takeReply(store, 'r-1', 'm-7')).toBeNull()
    expect(bodies(bus.takeMailbox(store, 'r-1'))).toEqual(['before', 'after'])
  })
})

it('takes a decision once', () => {
  expect(bus.takeDecision(store, 'r-1', 'req/1')).toBeNull()
  bus.writeDecision(store, 'r-1', 'req/1', true)
  bus.writeDecision(store, 'r-1', 'req/2', false)
  expect([bus.takeDecision(store, 'r-1', 'req/1'), bus.takeDecision(store, 'r-1', 'req/2')]).toEqual([true, false])
  expect(bus.takeDecision(store, 'r-1', 'req/1')).toBeNull()
  expect(fs.readdirSync(bus.decisionsDir(store, 'r-1'))).toEqual([])
})

it('keeps nothing of a run that was deleted', () => {
  bus.deliver(store, 'r-1', send('a'))
  bus.takeMailbox(store, 'r-1')
  bus.writeDecision(store, 'r-1', 'req', true)
  bus.deliver(store, 'r-2', send('b'))
  bus.forgetRun(store, 'r-1')
  expect(inBus()).toEqual(['r-2.jsonl'])
})
