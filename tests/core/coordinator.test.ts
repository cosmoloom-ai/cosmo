import { folder } from './util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import * as coordinator from '../../src/core/coordinator'
import { Decision } from '../../src/core/coordinator'
import { Store } from '../../src/core/store'

const id = coordinator.promptId('r-1', 'perm-abc')

it('hands over an answer once', () => {
  const store = new Store(folder('workspace'))
  const no = { allow: false, reason: 'not on main', by: 'lead' }
  expect(coordinator.take(store, 'r-1', 'perm-abc')).toBeNull()
  coordinator.write(store, id, no)
  expect(coordinator.take(store, 'r-1', 'perm-abc')).toEqual(no)
  expect(coordinator.take(store, 'r-1', 'perm-abc')).toBeNull()
})

it('allows only what says so', () => {
  expect(Decision.from({ allow: 'yes' })).toEqual({ allow: false, reason: '', by: '' })
  expect(Decision.from(null).allow).toBe(false)
})

it('forgets the answers of a run that is removed', () => {
  const store = new Store(folder('workspace'))
  coordinator.write(store, id, Decision.from({ allow: true }))
  coordinator.write(store, coordinator.promptId('r-2', 'perm-abc'), Decision.from({ allow: true }))
  coordinator.forgetRun(store, 'r-1')
  expect(fs.existsSync(path.join(store.busDir(), 'r-1.coord'))).toBe(false)
  expect(coordinator.take(store, 'r-2', 'perm-abc')?.allow).toBe(true)
})

it('takes only prompt ids', () => {
  expect(coordinator.parseId(id)).toEqual(['r-1', 'perm-abc'])
  expect(coordinator.parseId('r-1:a:b')).toEqual(['r-1', 'a:b'])
  const root = folder('workspace')
  for (const bad of ['nope', 'r-1:', ':x', '../../elsewhere:x', '..\\elsewhere:x']) {
    expect(() => coordinator.write(new Store(root), bad, Decision.from({})), bad).toThrow(/not a prompt id/)
  }
  expect(fs.readdirSync(root)).toEqual([])
})

it('tells the coordinator how to answer', () => {
  const told = coordinator.message('tester', 'Bash', Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\r\n'), id)
  expect(told).toContain('tester asks for permission: Bash\nline 0\n')
  expect([told.includes('line 11\n'), told.includes('line 12')]).toEqual([true, false])
  expect(told).toContain('`cosmo approve r-1:perm-abc`')
})
