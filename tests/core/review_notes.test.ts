import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempDir, write } from './util/repo'
import * as notes from '../../src/core/review_notes'
import { Store } from '../../src/core/store'

describe('notes', () => {
  it('stay with their worktree until they are resolved or removed', () => {
    const store = new Store(tempDir())
    const [one, two] = ['/w/one', '/w/two']
    const a = notes.add(store, one, 'src/a.rs', null, 3, 'let x = 1;', ' Rename "x"\nplease ')
    const b = notes.add(store, one, 'src/b.rs', 2, 5, '}', 'Split this')
    notes.add(store, two, 'c.rs', 9, 5, '', 'odd range')
    expect(notes.list(store, one)).toEqual([a, b])
    expect(notes.list(store, two)[0]).toMatchObject({ start: null, line: 5 })
    expect(notes.formatNotes([a, b])).toBe('File: src/a.rs\nLine: 3\nUser comment: "Rename \\"x\\"\\nplease"\n\nFile: src/b.rs\nLines: 2-5\nUser comment: "Split this"')
    expect(notes.formatNotes([{ ...a, line: 0, body: 'a\\b' }])).toBe('File: src/a.rs\nScope: file\nUser comment: "a\\\\b"')
    notes.setResolved(store, one, a.id, true)
    notes.markSent(store, one, [b.id])
    expect(notes.list(store, one).map((n) => [n.resolved, n.sent_at !== null])).toEqual([[true, false], [false, true]])
    notes.clear(store, one, true)
    expect(notes.list(store, one).map((n) => n.id)).toEqual([b.id])
    notes.remove(store, one, b.id)
    notes.clear(store, two, false)
    expect(JSON.parse(fs.readFileSync(store.path('worktrees/review-notes.json'), 'utf8'))).toEqual({ worktrees: {} })
  })

  it('go with their line, their range too', () => {
    const note = { ...notes.Note.from({}), start: 1, line: 2, anchor: 'let x = 1;' }
    const at = (...lines: string[]): [number | null, number] => {
      const now = notes.moved(note, lines)
      return [now.start, now.line]
    }
    expect([at('a', '  let x = 1;'), at('new', 'a', 'b', 'let x = 1;'), at('let x = 1;'), at('gone'), at()]).toEqual([[1, 2], [3, 4], [1, 1], [1, 2], [1, 2]])
    // The nearest of two, and one without a text stays.
    expect(at('let x = 1;', 'b', 'c', 'd', 'let x = 1;')).toEqual([1, 1])
    expect(notes.relocate({ ...note, anchor: ' ' }, ['a', 'b', ''])).toBe(2)
  })

  // F1, F3
  it('are not lost to a damaged file, nor to values of a newer version', () => {
    const store = new Store(tempDir())
    write(store.root(), { 'worktrees/review-notes.json': JSON.stringify({ worktrees: { '/w': [{ id: 'n', path: 'a', line: 'x', body: 'keep', mood: 1 }] } }) })
    expect(notes.list(store, '/w')).toMatchObject([{ id: 'n', path: 'a', line: 0, body: 'keep' }])
    write(store.root(), { 'worktrees/review-notes.json': '{ damaged' })
    expect(() => notes.add(store, '/w', 'a.rs', null, 1, '', 'lost?')).toThrow('is not valid JSON')
    expect(fs.readdirSync(path.join(store.root(), 'worktrees')).filter((name) => name.includes('.corrupt-'))).toHaveLength(1)
  })
})
