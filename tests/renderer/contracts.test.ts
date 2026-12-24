import { describe, expect, it } from 'vitest'
import type { Doc, Op } from '../../src/core/contracts'
import { entriesOf, lineOf } from '../../src/renderer/features/design/contracts/find'

const op = (method: string, path: string, more: Partial<Op> = {}): Op => ({ method, path, id: '', summary: '', description: '', deprecated: false, params: [], request: [], responses: [], messages: [], diagrams: [], code: [], ...more })
const doc = { sections: [{ title: 'Times', description: '', ops: [op('GET', '/times', { summary: 'Free times' })] }, { title: 'Bookings', description: '', ops: [op('GET', '/bookings/{id}'), op('DELETE', '/bookings/{id}')] }], schemas: [{ title: 'Booking', lines: [] }] } as unknown as Doc

describe('the list of a contract', () => {
  const found = (words: string): string[] => entriesOf(doc, words, 'Schemas').map((entry) => (entry.kind === 'op' ? `${entry.op.method} ${entry.op.path}` : entry.kind === 'title' ? `# ${entry.label}` : entry.label))

  it('finds operations and schemas, and drops titles without any', () => {
    expect(found('')).toEqual(['# Times', 'GET /times', '# Bookings', 'GET /bookings/{id}', 'DELETE /bookings/{id}', '# Schemas', 'Booking'])
    expect(found('delete')).toEqual(['# Bookings', 'DELETE /bookings/{id}'])
    expect(found('free')).toEqual(['# Times', 'GET /times'])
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
