import { describe, expect, it } from 'vitest'
import { fit, rank } from '../../src/renderer/features/palette/rank'
import { within } from '../limits'

const never = (_id: string): number => 0

describe('fit', () => {
  it('puts the name before its start, its words, a part of it, its short form and what is said about it', () => {
    const fits = [fit('new task', 'New task'), fit('new', 'New task'), fit('task', 'New task'), fit('ask', 'New task'), fit('nt', 'New task'), fit('worktree', 'New task', 'in a worktree'), fit('nwtsk', 'New task')]
    expect(fits).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it('takes every word, in any order', () => {
    expect(fit('task new', 'New task')).toBe(2)
    expect(fit('task old', 'New task')).toBeNull()
  })

  it('does not find letters that are strewn over a sentence', () => {
    expect(fit('gcl', 'Git: show the changes since the last commit')).toBeNull()
    expect(fit('chkout', 'Fix the checkout')).toBe(6)
  })

  it('knows the letters of other languages', () => {
    expect(fit('ÇALIŞMA', 'Çalışma ağacı')).toBe(1)
    expect(fit('calisma agaci', 'Çalışma ağacı')).toBe(0)
  })
})

describe('rank', () => {
  const items = [{ id: 'a', group: 'files', name: 'task.ts' }, { id: 'b', group: 'commands', name: 'New task' }, { id: 'c', group: 'commands', name: 'Task list' }, { id: 'd', group: 'files', name: 'my_task.ts' }]
  const ids = (query: string, usedAt = never): string => rank(items, query, usedAt, 10).map(({ id }) => id).join('')

  it('keeps groups together, the one with the best row first', () => {
    expect(ids('task')).toBe('adcb')
    expect(ids('new')).toBe('b')
  })

  it('lets what was used last go first, but never before a better name', () => {
    expect(ids('task', (id) => (id === 'c' ? 1 : 0))).toBe('cbad')
    expect(ids('new task', (id) => (id === 'a' ? 1 : 0)).startsWith('b')).toBe(true)
  })

  it('stays quick with many rows', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: `${i}`, group: 'sessions', name: `Fix lane ${i} of the checkout`, about: 'feature/checkout-lanes' }))
    const from = performance.now()
    expect(rank(many, 'chkout', never, 200)).toHaveLength(200)
    expect(performance.now() - from).toBeLessThan(within(100))
  })
})
