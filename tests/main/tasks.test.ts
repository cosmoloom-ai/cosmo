import { folder } from '../core/util/sandbox'
import fs from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'
import { Store } from '../../src/core/store'
import * as tasks from '../../src/core/tasks'
import { Emitter } from '../../src/core/util/emitter'
import type { App } from '../../src/main/app'
import { tasksFeature } from '../../src/main/features/tasks'

vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {} }))

let root = ''
let store: Store
let feature: ReturnType<typeof tasksFeature>
beforeEach(() => {
  root = folder('tasks')
  store = new Store(root)
  store.ensure()
  const events = Object.assign(new Emitter<{ change: { domain: string; ids: string[] } }>(), { bump: () => {} })
  feature = tasksFeature({
    workspaces: { get: () => ({ root, ws: { store, events } }) }, prefs: { get: () => ({ new_worktree: true }) },
    sessions: { of: () => ({ startTask: (id: string) => { if (id === 'none') throw new Error('No such task'); return `run-${id}` } }) }
  } as unknown as App)
})
it('adds tasks with what they come after, and refuses a circle', () => {
  const [a, b] = feature.call.add(root, [{ title: ' Model ' }, { title: 'Page', after: [0], criteria: ['Shows it'] }]) as [string, string]
  expect(tasks.load(store)).toMatchObject([{ id: a, title: 'Model', placement: 'worktree' }, { id: b, needs: [a], criteria: [{ text: 'Shows it', met: false }] }])
  expect(() => feature.call.edit(root, a, { needs: [b] })).toThrow(/Page/)
  expect(() => feature.call.edit(root, a, { needs: [a] })).toThrow(/Model/)
})

it('brings a deleted task back to its place, with what needed it', () => {
  const [a, b, c] = feature.call.add(root, [{ title: 'A' }, { title: 'B' }, { title: 'C', after: [1] }]) as [string, string, string]
  const removed = feature.call.remove(root, [b])
  expect(tasks.load(store).map(({ id, needs }) => [id, needs])).toEqual([[a, []], [c, []]])
  feature.call.restore(root, removed)
  expect(tasks.load(store).map(({ id, needs }) => [id, needs])).toEqual([[a, []], [b, []], [c, [b]]])
})

it('starts what it can and says why the rest does not', async () => {
  expect(await feature.call.start(root, ['one', 'none'])).toEqual({ runs: ['run-one'], failed: [{ id: 'none', error: 'No such task' }] })
})

it('does not take a damaged list for an empty one', () => {
  fs.writeFileSync(store.path('tasks.json'), '[{ "title": "Half')
  expect(() => tasks.tryLoad(store)).toThrow(/tasks\.json\.corrupt-/)
  expect(tasks.tryLoad(store)).toEqual([])
})
