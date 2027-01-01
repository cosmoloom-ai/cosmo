import { describe, expect, it } from 'vitest'
import { parseDiff } from '../../src/core/git/diff'
import { buildRows, type Opened, pickedIn, type Row, widest } from '../../src/renderer/features/diff/rows'
import { changedWords } from '../../src/renderer/features/diff/words'
import { within } from '../limits'

const DIFF = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -3,5 +3,6 @@ function a()
 three
-four
-five
+FOUR
+FIVE
+FIVE AND A HALF
 six
 seven
@@ -20,3 +21,2 @@
 twenty
-gone
 last
`
const NONE: Opened = new Map()
const lines = parseDiff(DIFF)
const SIGNS = { added: '+', removed: '-', context: ' ' }
const shown = (rows: readonly Row[]): string[] => rows.map((row) => {
  if (row.kind === 'line') return `${SIGNS[row.cell.kind]}${row.cell.no} ${row.cell.text}`
  if (row.kind === 'pair') return [row.left, row.right].map((cell) => (cell ? `${cell.no} ${cell.text}` : '·')).join(' | ')
  return row.kind === 'gap' ? `… ${row.from} ${row.count}` : `meta ${row.text}`
})

describe('the rows of a diff', () => {
  it('stand below each other, and what lies between the hunks is one row', () => {
    const { rows, blocks } = buildRows(lines, { split: false, opened: NONE, file: null })
    expect(shown(rows)).toEqual([
      '… 1 2', ' 3 three', '-4 four', '-5 five', '+4 FOUR', '+5 FIVE', '+6 FIVE AND A HALF', ' 7 six', ' 8 seven', '… 9 12', ' 21 twenty', '-21 gone', ' 22 last', '… 23 null'
    ])
    expect(blocks.map(({ picked }) => picked)).toEqual([{ removed: [[4, 5]], added: [[4, 6]] }, { removed: [[21, 21]], added: [] }])
  })

  it('stand beside each other with the numbers of both sides', () => {
    expect(shown(buildRows(lines, { split: true, opened: NONE, file: null }).rows)).toEqual([
      '… 1 2', '3 three | 3 three', '4 four | 4 FOUR', '5 five | 5 FIVE', '· | 6 FIVE AND A HALF', '6 six | 7 six', '7 seven | 8 seven', '… 9 12', '20 twenty | 21 twenty', '21 gone | ·', '22 last | 22 last', '… 23 null'
    ])
  })

  it('open between the hunks from either end, up to the end of the file', () => {
    const file = Array.from({ length: 24 }, (_, i) => `line ${i + 1}`)
    const open = (id: string, top: number, bottom: number): string[] => shown(buildRows(lines, { split: true, opened: new Map([[id, [top, bottom]]]), file }).rows)
    const part = open('9', 2, 1)
    expect(part.slice(part.indexOf('7 seven | 8 seven') + 1, part.indexOf('20 twenty | 21 twenty'))).toEqual(['8 line 9 | 9 line 9', '9 line 10 | 10 line 10', '… 11 9', '19 line 20 | 20 line 20'])
    expect(open('9', Infinity, 0).filter((row) => row.startsWith('…'))).toEqual(['… 1 2', '… 23 2'])
    expect(open('23', 20, 0).at(-1)).toBe('24 line 24 | 24 line 24')
    // Nothing more is offered where the file ends.
    expect(shown(buildRows(lines, { split: false, opened: NONE, file: file.slice(0, 22) }).rows).at(-1)).toBe(' 22 last')
    expect(shown(buildRows(parseDiff(`${DIFF}\\ No newline at end of file\n`), { split: false, opened: NONE, file: null }).rows).at(-1)).toBe(' 22 last')
  })

  it('give the changed lines of a selection, on both sides', () => {
    const { rows } = buildRows(lines, { split: true, opened: NONE, file: null })
    const from = rows.findIndex((row) => row.kind === 'pair' && row.block === 0)
    expect(pickedIn(rows.slice(from - 1, from + 2))).toEqual({ removed: [[4, 4], [5, 5]], added: [[4, 4], [5, 5]] })
    expect(pickedIn(rows.slice(from - 1, from))).toBeNull()
  })

  it('show a file that is all new, and one that is gone', () => {
    expect(shown(buildRows(parseDiff('@@ -0,0 +1,2 @@\n+a\n+b\n'), { split: false, opened: NONE, file: ['a', 'b'] }).rows)).toEqual(['+1 a', '+2 b'])
    expect(shown(buildRows(parseDiff('@@ -1,2 +0,0 @@\n-a\n-b\n'), { split: false, opened: NONE, file: null }).rows)).toEqual(['-1 a', '-2 b'])
  })

  it('know how wide the longest line is', () => {
    expect([widest([{ text: 'abc' }, { text: '\tab' }]), widest([{ text: '日本語' }]), widest([])]).toEqual([6, 6, 0])
  })
})

describe('the words that changed', () => {
  const marked = (before: string, after: string): string[] | null => {
    const found = changedWords(before, after)
    const mark = (text: string, ranges: readonly (readonly [number, number])[]): string => ranges.toReversed().reduce((out, [from, to]) => `${out.slice(0, from)}[${out.slice(from, to)}]${out.slice(to)}`, text)
    return found && [mark(before, found[0]), mark(after, found[1])]
  }
  it('are marked on both lines', () => {
    expect(marked('const total = sum(items)', 'const total = sum(items, discount)')).toEqual(['const total = sum(items)', 'const total = sum(items[, discount])'])
    expect(marked('  return a + b', '  return a - b')).toEqual(['  return a [+] b', '  return a [-] b'])
    expect(marked('let naïve = 1', 'let naive = 1')).toEqual(['let [naïve] = 1', 'let [naive] = 1'])
  })
  it('are left alone where the lines have too little in common', () => {
    expect(marked('import fs from "node:fs"', 'export const answer = 42')).toBeNull()
    expect(marked('', 'x')).toBeNull()
  })
  it('take little time on a very long line', () => {
    const long = Array.from({ length: 20_000 }, (_, i) => `w${i}`).join(' ')
    const start = performance.now()
    expect(changedWords(`${long} a ${long}`, `${long} b ${long}`)?.[0]).toHaveLength(1)
    expect(performance.now() - start).toBeLessThan(within(500))
  })
})
