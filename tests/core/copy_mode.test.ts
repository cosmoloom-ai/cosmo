import { describe, expect, it } from 'vitest'
import { type Pos, Text } from '../../src/core/copy_mode'

const text = (cols: number, ...lines: string[]): Text => new Text(lines.length, cols, (y) => [...lines[y]!.padEnd(cols)])

describe('copy mode', () => {
  it('words, as in vi', () => {
    const t = text(12, 'foo.bar baz', '  qux-1 end')
    const cases: [string, Pos, Pos][] = [
      ['foo to the dot', t.wordForward([0, 0], false), [3, 0]],
      ['the dot to bar', t.wordForward([3, 0], false), [4, 0]],
      ['a big word', t.wordForward([0, 0], true), [8, 0]],
      ['into the next row', t.wordForward([8, 0], false), [2, 1]],
      ['from a blank', t.wordForward([11, 0], false), [2, 1]],
      ['back over rows', t.wordBack([2, 1], false), [8, 0]],
      ['back to its start', t.wordBack([6, 0], false), [4, 0]],
      ['back a big word', t.wordBack([8, 0], true), [0, 0]],
      ['nothing before the start', t.wordBack([0, 0], false), [0, 0]],
      ['the end', t.wordEnd([0, 0], false), [2, 0]],
      ['the end of a big word', t.wordEnd([2, 0], true), [6, 0]],
      ['the end of the next', t.wordEnd([8, 0], false), [10, 0]],
      ['the end in the next row', t.wordEnd([10, 0], false), [4, 1]]
    ]
    for (const [what, got, want] of cases) expect(got, what).toEqual(want)
  })

  it('lines, paragraphs and edges', () => {
    const t = text(11, '  one two  ', '', 'three', 'four', '', 'five')
    expect([t.lineStart(0), t.lineEnd(0), t.lineEnd(1)]).toEqual([2, 8, 0])
    expect([t.paragraph(0, true), t.paragraph(1, true), t.paragraph(5, false), t.paragraph(3, false)]).toEqual([1, 4, 4, 1])
    expect([t.paragraph(5, true), t.paragraph(1, false)], 'no blank row: the edge').toEqual([5, 0])
    expect([t.bottom(), t.moveRows([3, 1], -5), t.moveRows([3, 1], 50)]).toEqual([[0, 5], [3, 0], [3, 5]])
    expect([t.wordForward([0, 5], false), t.wordEnd([10, 5], false)], 'nothing goes past the end').toEqual([[10, 5], [10, 5]])
  })
})
