import fs from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import * as gates from '../../src/core/gates'
import * as inbox from '../../src/core/inbox'
import { now } from '../../src/core/model'
import { Store } from '../../src/core/store'
import { useTemp } from './util/temp'

const temp = useTemp()
let store: Store
beforeEach(() => void (store = new Store(temp.at('shop'))))

const item = (title: string, more: Partial<inbox.InboxItem> = {}): inbox.InboxItem => ({ ...inbox.InboxItem.new_('question', 'Lead', title, ''), ...more })
const titles = (): string[] => inbox.load(store).map((i) => i.title)
const DAY = 86_400

describe('the inbox', () => {
  it('is newest first, and changes and deletes what it is told to', () => {
    const old = item('old', { created: now() - 10 })
    inbox.push(store, item('new'))
    inbox.push(store, old)
    expect(titles()).toEqual(['new', 'old'])
    expect(inbox.update(store, old.id, (i) => void (i.state = 'answered'))).toMatchObject({ title: 'old', state: 'answered' })
    expect(inbox.update(store, 'i-none', () => {})).toBeNull()
    expect(inbox.updateWhere(store, (i) => i.state === 'open', (i) => void (i.state = 'archived'))).toBe(1)
    expect(inbox.removeWhere(store, (i) => i.state === 'answered')).toBe(1)
    expect(titles()).toEqual(['new'])
  })

  it('lets old and too many closed items go, never an open one', () => {
    const closed = Array.from({ length: 600 }, (_, n) => item(`closed ${n}`, { state: 'archived', created: now() - n }))
    const open = item('open', { created: now() - 400 * DAY })
    store.writeJson('inbox.json', [open, item('long ago', { state: 'answered', created: now() - 31 * DAY }), ...closed])
    inbox.push(store, item('new'))
    const left = titles()
    expect(left).toHaveLength(502)
    expect(left).toEqual(expect.arrayContaining(['open', 'new', 'closed 0', 'closed 499']))
    expect(left).not.toContain('closed 500')
  })

  it('reads what a newer Cosmo wrote', () => {
    store.writeJson('inbox.json', [{ id: 'i-1', kind: 'poll', state: 'snoozed', title: 'x' }, { id: 'i-2' }])
    expect(inbox.load(store).map((i) => [i.kind, i.state])).toEqual([['report', 'open'], ['question', 'open']])
    expect(fs.readdirSync(store.path(''))).toEqual(['inbox.json'])
  })
})

describe('a gate', () => {
  const ask = (options: string[] = []): gates.Gate => gates.create(store, 't-1', ' Ship it? ', options, 'Lead', 'r-1')
  const failure = (id: string, answer: string): unknown => {
    try {
      return gates.resolve(store, id, answer, 'user')
    } catch (e) {
      return e instanceof gates.ResolveError ? [e.kind, e.message] : e
    }
  }

  it('takes the first answer, in the words of its options', () => {
    expect(() => gates.create(store, null, '  ', [], 'Lead', null)).toThrow('the question is empty')
    const { id } = ask([' Yes ', '', 'No'])
    expect(gates.load(store)[0]).toMatchObject({ question: 'Ship it?', options: ['Yes', 'No'], answer: null })
    expect(failure('gate-0', 'yes')).toEqual(['not_found', 'no such gate'])
    expect(failure(id, 'maybe')).toEqual(['invalid_answer', 'answer with one of: Yes, No'])
    expect(gates.resolve(store, id, ' yes', 'user')).toMatchObject({ answer: 'Yes', resolved_by: 'user' })
    expect(gates.resolve(store, id, 'YES', 'Lead')).toMatchObject({ resolved_by: 'user' })
    expect(failure(id, 'No')).toEqual(['answer_conflict', 'answer_conflict: already resolved as `Yes`'])
    expect(gates.load(store).some(gates.Gate.isOpen)).toBe(false)
  })

  it('goes a month after its answer; an open one stays', () => {
    const [answered, open] = [ask(), ask()]
    gates.resolve(store, answered.id, 'fine', 'user')
    store.writeJson('gates.json', gates.load(store).map((g) => ({ ...g, created: 1, resolved: g.resolved && 1 })))
    const added = ask()
    expect(gates.load(store).map((g) => g.id)).toEqual([open.id, added.id])
  })
})
