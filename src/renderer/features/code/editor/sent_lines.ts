import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view'

/** Lines an agent was sent. `anchor` is the text of the last one: when it is another now, the lines have moved on. */
export interface SentLines {
  start: number
  line: number
  anchor: string
}
export const setSentLines = StateEffect.define<readonly SentLines[]>()

const mark = Decoration.line({ class: 'cm-sentLine' })

export const sentLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, { changes, effects, state: { doc } }) {
    const set = effects.find((effect) => effect.is(setSentLines))?.value as readonly SentLines[] | undefined
    if (!set) return marks.map(changes)
    const lines = new Set<number>()
    for (const { start, line, anchor } of set) {
      if (line > doc.lines || doc.line(line).text.trim() !== anchor.trim()) continue
      for (let n = Math.max(1, start); n <= line; n++) lines.add(n)
    }
    return Decoration.set([...lines].sort((a, b) => a - b).map((n) => mark.range(doc.line(n).from)))
  },
  provide: (field) => [EditorView.decorations.from(field), EditorView.theme({ '.cm-sentLine': { boxShadow: 'inset 2px 0 var(--t-blue)' } })]
})
