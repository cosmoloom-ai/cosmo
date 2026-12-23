import { describe, expect, it } from 'vitest'
import type { Doc, Op } from '../../src/core/contracts'
import { entriesOf, lineOf } from '../../src/renderer/features/plan/contracts/find'
import { nextOf, wayOf } from '../../src/renderer/features/plan/overview/way'
import { canStart, matches, neighbour, NO_FILTER } from '../../src/renderer/features/plan/tasks/model'
import type { PlanJob, PlanPart, PlanReview, PlanState } from '../../src/shared/plan'
import type { TaskInfo } from '../../src/shared/tasks'
import type { Work } from '../../src/shared/work'

const state = (more: Partial<PlanState> = {}): PlanState => ({
  intent: '', interview: { idea: '', questions: [] }, requirements: [], uncovered: [], fresh: { requirements: 'new', tasks: 'new' }, steps: [], projects: [], platforms: [], ui: true, rules: null,
  code: false, offer: false, tasks: { todo: 0, doing: 0, review: 0, done: 0 }, ...more
})
const R = { id: 'R-001', kind: 'functional', priority: 'must', text: 'Lists', acceptance: '' } as PlanState['requirements'][number]
const job = (part: PlanPart, now: PlanJob['state']): PlanJob => ({ id: part, part, does: 'intent', agent: 'claude', state: now, since: 0, items: [], error: null }) as unknown as PlanJob
const next = (of: PlanState, jobs: PlanJob[] = [], reviews: PlanReview[] = []): PlanPart | null => nextOf(wayOf(of, jobs, reviews), of)

describe('the way of a plan', () => {
  it('goes from one part to the next, and never stops at the rules', () => {
    expect(next(state())).toBe('intent')
    expect(next(state({ intent: 'An app' }))).toBe('requirements')
    const planned = state({ intent: 'An app', requirements: [R], fresh: { requirements: 'up_to_date', tasks: 'new' } })
    expect(next(planned)).toBe('tasks')
    expect(next({ ...planned, steps: [{ id: 'api', on: true, fresh: 'new', ran_at: 0, scopes: [] }] })).toBe('api')
    expect(next({ ...planned, steps: [{ id: 'api', on: false, fresh: 'new', ran_at: 0, scopes: [] }] })).toBe('tasks')
    expect(next({ ...planned, fresh: { requirements: 'up_to_date', tasks: 'up_to_date' }, tasks: { todo: 0, doing: 1, review: 0, done: 3 } })).toBeNull()
  })

  it('stops at what waits for the user first, and waits while an agent writes', () => {
    const planned = state({ intent: 'An app', requirements: [R] })
    expect(next(planned, [job('intent', 'working')])).toBeNull()
    expect(next(planned, [job('requirements', 'failed')])).toBe('requirements')
    expect(next(planned, [job('tasks', 'working')], [{ part: 'requirements' } as PlanReview])).toBe('requirements')
    expect(next(state({ interview: { idea: 'An app', questions: [{ question: 'Who?', suggestion: '', answer: '' }] } } as unknown as Partial<PlanState>))).toBe('intent')
  })

  it('says what is out of date', () => {
    const old = state({ intent: 'An app', requirements: [R], fresh: { requirements: 'update', tasks: 'up_to_date' }, tasks: { todo: 0, doing: 0, review: 0, done: 1 }, uncovered: ['R-001'] })
    expect(wayOf(old, [], []).map(({ part, mark }) => `${part} ${mark}`)).toEqual(['manifest open', 'intent done', 'requirements stale', 'tasks stale'])
  })
})

const task = (id: string, more: Partial<TaskInfo> = {}): TaskInfo => ({ id, title: id, detail: '', status: 'todo', criteria: [], needs: [], requirements: [], crew: null, agent: null, placement: 'worktree', source: null, created: 0, updated: 0, waits: [], ...more })

describe('the board', () => {
  it('filters by words, by who has it, by requirement and by what can start', () => {
    const one = task('a', { title: 'List free times', requirements: ['R-001'], crew: 'c1' })
    expect(matches(one, { ...NO_FILTER, text: 'free r-001' })).toBe(true)
    expect(matches(one, { ...NO_FILTER, text: 'free book' })).toBe(false)
    expect(matches(one, { ...NO_FILTER, owner: 'crew:c1' })).toBe(true)
    expect(matches(one, { ...NO_FILTER, owner: 'none' })).toBe(false)
    expect(matches(one, { ...NO_FILTER, requirement: 'R-002' })).toBe(false)
    expect(matches({ ...one, waits: ['b'] }, { ...NO_FILTER, ready: true })).toBe(false)
  })

  it('takes the keyboard over empty columns, and stays at the ends', () => {
    const columns = [[task('a'), task('b'), task('c')], [], [task('d')], [task('e'), task('f')]]
    const go = (from: string | null, key: string): string | null => neighbour(columns, from, key)
    expect([go('c', 'ArrowRight'), go('d', 'ArrowLeft'), go('d', 'ArrowRight'), go('a', 'ArrowDown'), go('a', 'ArrowUp'), go('a', 'ArrowLeft'), go(null, 'ArrowDown')]).toEqual(['d', 'a', 'e', 'b', null, null, 'a'])
  })

  it('starts nothing that is done or that somebody works on', () => {
    expect(canStart(task('a'), null)).toBe(true)
    expect(canStart(task('a'), { live: true } as Work)).toBe(false)
    expect(canStart(task('a'), { live: false } as Work)).toBe(true)
    expect(canStart(task('a', { status: 'done' }), null)).toBe(false)
  })
})

const op = (method: string, path: string, more: Partial<Op> = {}): Op => ({ method, path, id: '', summary: '', description: '', deprecated: false, params: [], request: [], responses: [], messages: [], requirements: [], diagrams: [], code: [], ...more })
const doc = { sections: [{ title: 'Times', description: '', ops: [op('GET', '/times', { summary: 'Free times', requirements: ['R-001'] })] }, { title: 'Bookings', description: '', ops: [op('GET', '/bookings/{id}'), op('DELETE', '/bookings/{id}')] }], schemas: [{ title: 'Booking', lines: [] }] } as unknown as Doc

describe('the list of a contract', () => {
  const found = (words: string): string[] => entriesOf(doc, words, 'Schemas').map((entry) => (entry.kind === 'op' ? `${entry.op.method} ${entry.op.path}` : entry.kind === 'title' ? `# ${entry.label}` : entry.label))

  it('finds operations and schemas, and drops titles without any', () => {
    expect(found('')).toEqual(['# Times', 'GET /times', '# Bookings', 'GET /bookings/{id}', 'DELETE /bookings/{id}', '# Schemas', 'Booking'])
    expect(found('delete')).toEqual(['# Bookings', 'DELETE /bookings/{id}'])
    expect(found('r-001')).toEqual(['# Times', 'GET /times'])
    expect(found('nothing')).toEqual([])
  })

  it('keeps the key of a row while the list is filtered', () => {
    const key = (words: string): string => entriesOf(doc, words, '').find((entry) => entry.kind === 'op' && entry.op.method === 'DELETE')!.key
    expect(key('delete')).toBe(key(''))
  })

  it('finds the line of an operation and of a schema', () => {
    const source = ['openapi: 3.1.0', 'paths:', '  /times:', '    get:', '      summary: Free', "  '/bookings/{id}':", '    get:', '      summary: One', '    delete:', '      summary: Gone', 'components:', '  schemas:', '    Booking:', '      type: object'].join('\n')
    const line = (words: string): number | null => lineOf(source, entriesOf(doc, words, '').find(({ kind }) => kind !== 'title')!)
    expect([line('/times'), line('get /bookings'), line('delete'), lineOf(source, { kind: 'schema', key: '', at: 0, label: 'Booking' }), lineOf(source, { kind: 'op', key: '', op: op('GET', '/none') })]).toEqual([4, 7, 9, 13, null])
  })
})
