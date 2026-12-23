import { type EditorState, type Extension, StateField, type Text, type TransactionSpec } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import { type Block, blocks, type Choice, hasMarkers, nextIndex, resolve } from '../../../../core/merge_conflicts/text'
import { t } from '../../../lib/i18n'
import { changesTo } from './text_change'

interface Found {
  blocks: readonly Block[]
  marks: DecorationSet
}
const NONE: Found = { blocks: [], marks: Decoration.none }
const CHOICES: readonly Choice[] = ['current', 'incoming', 'both']

/** The change that leaves one side of a conflict, or of all of them. */
export function accept(state: EditorState, index: number | null, choice: Choice): TransactionSpec {
  const next = resolve(state.doc.toString(), index, choice)
  return next === null ? {} : { changes: changesTo(state.doc, next), userEvent: 'input.resolve' }
}

/** The buttons over a conflict. */
class Choices extends WidgetType {
  constructor(readonly index: number) {
    super()
  }
  eq(other: Choices): boolean {
    return other.index === this.index
  }
  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('div')
    bar.className = 'cm-conflictBar'
    for (const choice of CHOICES) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = t(`conflict.accept_${choice}`)
      button.onclick = () => view.dispatch(accept(view.state, this.index, choice))
      bar.append(button)
    }
    return bar
  }
  ignoreEvent(): boolean {
    return true
  }
}

const line = (name: string): Decoration => Decoration.line({ class: `cm-conflict-${name}` })
const LINES = { marker: line('marker'), current: line('current'), base: line('base'), incoming: line('incoming') }

function find(doc: Text): Found {
  const text = doc.toString()
  if (!hasMarkers(text)) return NONE
  const found = blocks(text)
  const marks = found.flatMap((block, i) => {
    const { start, base, separator, end } = block
    const ranges = [Decoration.widget({ widget: new Choices(i), block: true, side: -1 }).range(doc.line(start + 1).from)]
    for (let n = start; n <= end; n++) {
      const kind = n === start || n === base || n === separator || n === end ? 'marker' : n < (base ?? separator) ? 'current' : n < separator ? 'base' : 'incoming'
      ranges.push(LINES[kind].range(doc.line(n + 1).from))
    }
    return ranges
  })
  return { blocks: found, marks: Decoration.set(marks) }
}

const MARKER = /<{7}|>{7}|={7}|\|{7}/

const field = StateField.define<Found>({
  create: ({ doc }) => find(doc),
  update(value, { docChanged, changes, newDoc }) {
    if (!docChanged) return value
    // A text without conflicts is only looked through again when something that could be a marker came in.
    let isNew = value !== NONE
    if (!isNew) changes.iterChanges((_fromA, _toA, fromB, toB) => (isNew ||= MARKER.test(newDoc.sliceString(newDoc.lineAt(fromB).from, newDoc.lineAt(toB).to))))
    return isNew ? find(newDoc) : value
  },
  provide: (self) => EditorView.decorations.from(self, ({ marks }) => marks)
})

/** The merge conflicts in a text. */
export const conflictsIn = (state: EditorState): readonly Block[] => state.field(field).blocks

/** Goes to the next conflict after the cursor, or the one before it, round and round. */
export function goToConflict(view: EditorView, back: boolean): void {
  const found = conflictsIn(view.state)
  const at = view.state.doc.lineAt(view.state.selection.main.head).number - 1
  const here = found.findLastIndex(({ start }) => start <= at)
  const isOn = here >= 0 && found[here]!.end >= at
  const next = isOn ? nextIndex(here, back, found.length) : back ? (here < 0 ? found.length - 1 : here) : (here + 1) % found.length
  const target = next === null ? undefined : found[next]
  if (!target) return
  const { from } = view.state.doc.line(target.start + 1)
  view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
  view.focus()
}

/** Conflicts of a merge: their sides in two colours, and buttons that leave one of them. */
export const conflicts: Extension = [
  field,
  EditorView.theme({
    '.cm-conflictBar': { display: 'flex', gap: '4px', padding: '4px 0 4px 2px' },
    '.cm-conflictBar button': { height: '24px', padding: '0 8px', borderRadius: '6px', background: 'var(--active)', fontFamily: 'var(--ui)', fontSize: 'var(--small)', fontWeight: '500', color: 'var(--fg)' },
    '.cm-conflictBar button:hover': { background: 'color-mix(in srgb, var(--fg) 14%, transparent)' },
    '.cm-conflict-marker': { color: 'var(--fg3)', background: 'var(--sunk)' },
    '.cm-conflict-current': { background: 'var(--add-bg)' },
    '.cm-conflict-base': { background: 'var(--sunk)' },
    '.cm-conflict-incoming': { background: 'color-mix(in srgb, var(--t-blue) 11%, transparent)' }
  })
]
