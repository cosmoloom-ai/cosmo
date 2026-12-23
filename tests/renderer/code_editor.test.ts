import { ensureSyntaxTree, type LanguageSupport, syntaxTree } from '@codemirror/language'
import { EditorState, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { inAKeyPress, quickly } from '../../src/renderer/features/code/editor/quick_parser'
import { changesTo } from '../../src/renderer/features/code/editor/text_change'
import { languageOfFile } from '../../src/renderer/lib/highlight'

const text = (lines: readonly string[]): Text => Text.of([...lines])
const after = (before: Text, next: string): string => EditorState.create({ doc: before }).update({ changes: changesTo(before, next) }).state.doc.toString()

describe('changes from one text to another', () => {
  it('leave alone what stayed: a cursor in an unchanged line keeps its place', () => {
    const before = text(['one', 'two', 'three', 'four', 'five'])
    const next = 'zero\none\nTWO\nthree\nfive'
    const state = EditorState.create({ doc: before, selection: { anchor: before.line(3).from + 2 } }).update({ changes: changesTo(before, next) }).state
    expect(state.doc.toString()).toBe(next)
    const { head } = state.selection.main
    expect([state.doc.lineAt(head).text, head - state.doc.lineAt(head).from]).toEqual(['three', 2])
  })

  it('are none for the same text', () => expect(changesTo(text(['a', '']), 'a\n')).toEqual([]))

  it('make every text of every other', () => {
    // The same numbers in every run.
    let seed = 7
    const random = (most: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % most
    const some = (): string[] => Array.from({ length: 1 + random(9) }, () => ['', 'a', 'b', 'c'][random(4)]!)
    for (let i = 0; i < 3000; i++) {
      const [from, to] = [some(), some().join('\n')]
      expect([from, to, after(text(from), to)]).toEqual([from, to, to])
    }
  })

  it('of texts with nothing in common are one', () => {
    const [from, to] = ['a', 'b'].map((letter) => Array.from({ length: 1000 }, (_, i) => `${letter}${i}`))
    expect(changesTo(text(from!), to!.join('\n'))).toHaveLength(1)
    expect(after(text(from!), to!.join('\n'))).toBe(to!.join('\n'))
  })
})

describe('colouring a long text', () => {
  it('ends its turn early in a key press, and later comes to the same as without', async () => {
    const support = await languageOfFile('a.ts')!.load() as LanguageSupport
    const doc = 'export const total = (items: Item[]): number => items.reduce((sum, { price }) => sum + price, 0)\n'.repeat(12_000)
    const change = { changes: { from: doc.length, insert: 'const b = 1' } }
    let state = EditorState.create({ doc, extensions: quickly(support) })
    inAKeyPress(() => {
      // The state is made when it is first asked for: here, as in the editor.
      state = state.update(change).state
    })
    expect(syntaxTree(state).length).toBeLessThan(state.doc.length)
    const plain = EditorState.create({ doc: state.doc, extensions: support })
    const [quick, slow] = [state, plain].map((one) => ensureSyntaxTree(one, one.doc.length, 60_000)!)
    expect(quick!.length).toBe(state.doc.length)
    expect(quick!.toString()).toBe(slow!.toString())
  })
})
