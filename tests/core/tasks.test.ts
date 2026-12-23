import fs from 'node:fs'
import { beforeEach, expect, it } from 'vitest'
import type { Seat } from '../../src/core/crew'
import { Store } from '../../src/core/store'
import * as tasks from '../../src/core/tasks'
import { useTemp } from './util/temp'

const temp = useTemp()
let store: Store
beforeEach(() => void (store = new Store(temp.at('shop'))))

const { Task } = tasks
const add = (title: string): tasks.Task => tasks.add(store, Task.new_(title, ''))
const only = (): tasks.Task => tasks.load(store)[0]!

it('gives added tasks an id of their own and keeps their order', () => {
  const first = add('a')
  const again = tasks.add(store, { ...Task.new_('b', ''), id: first.id, created: first.created - 50 })
  const blank = tasks.add(store, { ...Task.new_('c', ''), id: ' ' })
  expect(new Set([first.id, again.id, blank.id]).size).toBe(3)
  expect(first.created).toBeLessThan(again.created)
  expect(again.created).toBeLessThan(blank.created)
  expect(tasks.load(store)).toEqual([first, again, blank])
})

it('changes one task', () => {
  const { id } = add('a')
  store.writeJson('tasks.json', [{ ...only(), updated: 1 }])
  expect(tasks.edit(store, id, (t) => void (t.detail = 'more'))).toMatchObject({ title: 'a', detail: 'more' })
  expect(only().updated).toBeGreaterThan(1)
  expect(() => tasks.edit(store, 't-none', () => {})).toThrow('no task with id `t-none` in .cosmo/tasks.json')
  tasks.setStatus(store, id, 'review')
  tasks.setStatus(store, 't-none', 'done')
  expect(only().status).toBe('review')
  tasks.upsert(store, { ...only(), title: 'b' })
  tasks.upsert(store, Task.new_('new', ''))
  expect(tasks.load(store).map((t) => t.title)).toEqual(['b', 'new'])
  tasks.remove(store, id)
  expect(tasks.load(store).map((t) => t.title)).toEqual(['new'])
})

it('knows which tasks wait for others', () => {
  const [a, b, c] = [add('a'), add('b'), add('c')]
  tasks.edit(store, b.id, (task) => void (task.needs = [a.id]))
  tasks.edit(store, c.id, (task) => void (task.needs = [b.id]))
  expect(tasks.comesAfter(c.id, a.id, tasks.load(store))).toBe(true)
  expect(tasks.comesAfter(a.id, c.id, tasks.load(store))).toBe(false)
  tasks.remove(store, b.id)
  expect(tasks.load(store).find((t) => t.id === c.id)!.needs).toEqual([])
})

it('moves tasks to a place in a column', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(add) as [tasks.Task, tasks.Task, tasks.Task, tasks.Task]
  tasks.move(store, [d.id, b.id], 'doing', a.id)
  expect(tasks.load(store).map((t) => `${t.title} ${t.status}`)).toEqual(['b doing', 'd doing', 'a todo', 'c todo'])
  tasks.move(store, [b.id], 'todo', null)
  tasks.move(store, ['t-gone'], 'done', c.id)
  expect(tasks.load(store).map((t) => t.title)).toEqual(['d', 'a', 'c', 'b'])
})

it('gives tasks to a crew or to one agent', () => {
  const [a, b] = [add('a'), add('b')]
  const seat: Seat = { role: 'Agent', agent: 'codex', model: 'default', effort: 'default', permission: 'inherit', instructions: '' }
  tasks.assign(store, [a.id], 'Shop crew', seat)
  tasks.assign(store, [b.id], null, seat)
  expect(tasks.load(store).map((t) => [t.crew, t.agent?.agent ?? null])).toEqual([['Shop crew', null], [null, 'codex']])
  tasks.assign(store, [a.id, b.id], null, null)
  expect(tasks.load(store).map((t) => [t.crew, t.agent])).toEqual([[null, null], [null, null]])
})

it('reads what a newer Cosmo wrote, and never writes over a damaged list', () => {
  store.writeJson('tasks.json', [{ id: 't-1', title: 'x', status: 'paused', placement: 'container', source: 'issue #42' }])
  expect(only()).toMatchObject({ status: 'todo', placement: 'worktree', source: 'issue #42' })
  fs.writeFileSync(store.path('tasks.json'), '[{"id": "t-1"')
  expect(() => add('new')).toThrow(/kept as/)
  const [kept] = fs.readdirSync(store.path(''))
  expect(kept).toMatch(/^tasks\.json\.corrupt-/)
  expect(fs.readFileSync(store.path(kept!), 'utf8')).toBe('[{"id": "t-1"')
})
