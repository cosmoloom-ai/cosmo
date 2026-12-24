import { describe, expect, it } from 'vitest'
import { cardsOf, firstPlace, firstWho, titleOf, withAgent } from '../../src/renderer/features/launcher/order'

const HERE = { agents: ['claude_code', 'codex', 'gemini'], usual: 'codex' }

describe('titleOf', () => {
  it('is the first line that says something, cut at a word', () => {
    expect(titleOf('\n\n  Save the cart  \nand more')).toBe('Save the cart')
    const long = `${'word '.repeat(30)}`
    expect(titleOf(long)).toMatch(/word…$/)
    expect(titleOf(long).length).toBeLessThanOrEqual(81)
    expect(titleOf('x'.repeat(200))).toBe(`${'x'.repeat(80)}…`)
    expect(titleOf('  \n ')).toBe('')
  })
})

describe('firstWho', () => {
  it('is the agent that starts new tasks when nothing else was chosen', () => {
    expect(firstWho({}, [], HERE)).toEqual(['codex'])
    expect(firstWho({}, [], { ...HERE, usual: 'gone' })).toEqual(['claude_code'])
    expect(firstWho({}, [], { agents: [], usual: '' })).toEqual([])
  })
  it('is the agents side by side that worked last, as far as they are there', () => {
    expect(firstWho({}, ['claude_code', 'gemini'], HERE)).toEqual(['claude_code', 'gemini'])
    // One of the two was taken off this computer.
    expect(firstWho({}, ['claude_code', 'gone'], HERE)).toEqual(['codex'])
    // A crew, as an earlier version kept it.
    expect(firstWho({}, ['crew c1'], HERE)).toEqual(['codex'])
  })
  it('is what it was opened with before what was chosen last, and one agent for a folder that is there', () => {
    expect(firstWho({ agent: 'gemini' }, ['claude_code', 'codex'], HERE)).toEqual(['gemini'])
    expect(firstWho({ cwd: '/trees/a' }, ['claude_code', 'gemini'], HERE)).toEqual(['codex'])
  })
})

it('adds an agent beside the others and takes it away again, never the last one', () => {
  expect(withAgent(['codex'], 'gemini')).toEqual(['codex', 'gemini'])
  expect(withAgent(['codex', 'gemini'], 'codex')).toEqual(['gemini'])
  expect(withAgent(['codex'], 'codex')).toEqual(['codex'])
})

it('starts where it was opened, else where it was last', () => {
  expect(firstPlace({}, '/shop', { new_worktree: true })).toEqual({ kind: 'new', base: null })
  expect(firstPlace({}, '/shop', { new_worktree: false })).toEqual({ kind: 'here' })
  expect(firstPlace({ cwd: '/trees/a' }, '/shop', { new_worktree: true })).toEqual({ kind: 'tree', path: '/trees/a' })
  expect(firstPlace({ cwd: '/shop' }, '/shop', { new_worktree: true })).toEqual({ kind: 'here' })
})

describe('cardsOf', () => {
  it('shows all when there is room, else those chosen and the first ones', () => {
    expect(cardsOf([1, 2, 3], () => false, 3)).toEqual({ shown: [1, 2, 3], more: [] })
    expect(cardsOf([1, 2, 3, 4, 5], () => false, 4)).toEqual({ shown: [1, 2, 3], more: [4, 5] })
    expect(cardsOf([1, 2, 3, 4, 5], (n) => n === 5, 4)).toEqual({ shown: [1, 2, 5], more: [3, 4] })
    // More chosen than there is room: all of them are seen.
    expect(cardsOf([1, 2, 3, 4, 5], (n) => n !== 1, 4).shown).toEqual(expect.arrayContaining([2, 3, 4, 5]))
  })
})
