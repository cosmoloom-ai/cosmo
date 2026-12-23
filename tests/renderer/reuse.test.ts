import { describe, expect, it } from 'vitest'
import { reuse } from '../../src/renderer/lib/reuse'

describe('reuse', () => {
  const last = { rows: [{ id: 1, tags: ['a'] }, { id: 2, tags: [] }], count: 2 }
  it('gives the last value back when nothing changed', () => {
    expect(reuse(last, structuredClone(last))).toBe(last)
  })
  it('keeps every part that did not change', () => {
    const next = reuse(last, { rows: [{ id: 1, tags: ['a'] }, { id: 2, tags: ['b'] }], count: 2 })
    expect(next).toEqual({ rows: [{ id: 1, tags: ['a'] }, { id: 2, tags: ['b'] }], count: 2 })
    expect(next.rows[0]).toBe(last.rows[0])
    expect(next.rows[1]).not.toBe(last.rows[1])
  })
  it('sees keys that came or went, and shorter lists', () => {
    expect(reuse({ a: 1, b: undefined }, { a: 1, c: undefined })).toEqual({ a: 1, c: undefined })
    expect(reuse([1, 2, 3], [1, 2])).toEqual([1, 2])
    expect(reuse(null, { a: 1 })).toEqual({ a: 1 })
  })
})
