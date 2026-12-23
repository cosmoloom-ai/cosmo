import { type EditorState, StateEffect, StateField, type Text, type TransactionSpec } from '@codemirror/state'
import { EditorView, gutter, GutterMarker, showTooltip, type Tooltip } from '@codemirror/view'
import type { Hunk } from '../../../../shared/files'
import { t } from '../../../lib/i18n'
import type { Doc } from '../doc'

/** Lines that are not as in the last commit, by their place in the text, which moves along with it. */
interface Mark {
  from: number
  to: number
  old: readonly string[]
  /** Nothing is there now: `from` is the start of the line it was before. */
  removed: boolean
}
interface Marks {
  list: readonly Mark[]
  /** The one whose old lines are shown. */
  open: number | null
}

export const setHunks = StateEffect.define<readonly Hunk[]>()
const openMark = StateEffect.define<number | null>()

function placed(doc: Text, hunks: readonly Hunk[]): Mark[] {
  return hunks.flatMap(({ line, lines, old }) => {
    if (line > doc.lines + 1) return []
    const from = doc.line(Math.min(line, doc.lines)).from
    return [{ from, to: lines ? doc.line(Math.min(line + lines - 1, doc.lines)).to : from, old, removed: lines === 0 }]
  })
}

const marks = StateField.define<Marks>({
  create: () => ({ list: [], open: null }),
  update(value, { docChanged, changes, effects, newDoc }) {
    let next = value
    if (docChanged && value.list.length) next = { list: value.list.map((mark) => ({ ...mark, from: changes.mapPos(mark.from, -1), to: changes.mapPos(mark.to, 1) })), open: null }
    for (const effect of effects) {
      if (effect.is(setHunks)) next = { list: placed(newDoc, effect.value), open: null }
      else if (effect.is(openMark)) next = { ...next, open: next.open === effect.value ? null : effect.value }
    }
    return next
  },
  provide: (field) => showTooltip.compute([field], (state) => tooltip(state, state.field(field)))
})

class Bar extends GutterMarker {
  constructor(readonly kind: 'added' | 'changed' | 'removed') {
    super()
    this.elementClass = `cm-mark-${kind}`
  }
}
const BARS = { added: new Bar('added'), changed: new Bar('changed'), removed: new Bar('removed') }

/** The mark on the line that starts at `from`; they are in order. */
function markAt({ list }: Marks, from: number): number {
  let [low, high] = [0, list.length - 1]
  while (low <= high) {
    const middle = (low + high) >> 1
    const mark = list[middle]!
    if (from < mark.from) high = middle - 1
    else if (from > mark.to) low = middle + 1
    else return middle
  }
  return -1
}

/** The change that puts the old lines back. */
export function reverted({ doc }: EditorState, { from, to, old, removed }: Mark): TransactionSpec {
  const text = old.join('\n')
  if (removed) return { changes: { from, insert: `${text}\n` } }
  if (old.length) return { changes: { from, to, insert: text } }
  // Added lines go with their line end, or the one before when they are the last.
  return { changes: to < doc.length ? { from, to: to + 1 } : { from: Math.max(0, from - 1), to } }
}

function tooltip(state: EditorState, { list, open }: Marks): Tooltip | null {
  const mark = open === null ? undefined : list[open]
  if (!mark) return null
  return {
    pos: mark.from,
    above: true,
    create(view) {
      const dom = document.createElement('div')
      dom.className = 'cm-oldLines'
      const text = document.createElement('pre')
      text.textContent = mark.old.length ? mark.old.join('\n') : t('code.lines_added')
      text.toggleAttribute('data-none', !mark.old.length)
      const foot = document.createElement('footer')
      const button = (label: string, run: () => void): void => {
        const element = document.createElement('button')
        element.type = 'button'
        element.textContent = label
        element.onclick = run
        foot.append(element)
      }
      if (!state.readOnly) button(t('code.revert_lines'), () => view.dispatch({ ...reverted(view.state, mark), userEvent: 'input.revert' }))
      button(t('common.close'), () => view.dispatch({ effects: openMark.of(null) }))
      dom.append(text, foot)
      return { dom }
    }
  }
}

/** Bars beside lines that were added, changed or removed since the last commit; a click shows what was there. */
export const gitMarks = (_doc: Doc) => [
  marks,
  gutter({
    class: 'cm-marks',
    lineMarker(view, line) {
      const mark = view.state.field(marks).list[markAt(view.state.field(marks), line.from)]
      return mark ? BARS[mark.removed ? 'removed' : mark.old.length ? 'changed' : 'added'] : null
    },
    lineMarkerChange: ({ startState, state }) => startState.field(marks) !== state.field(marks),
    domEventHandlers: {
      mousedown(view, line) {
        const at = markAt(view.state.field(marks), line.from)
        if (at < 0) return false
        view.dispatch({ effects: openMark.of(at) })
        return true
      }
    }
  }),
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.key !== 'Escape' || view.state.field(marks).open === null) return false
      view.dispatch({ effects: openMark.of(null) })
      return true
    }
  }),
  EditorView.theme({
    '.cm-marks': { width: '12px', order: '1' },
    '.cm-marks .cm-gutterElement': { position: 'relative', cursor: 'pointer' },
    '.cm-marks .cm-gutterElement::after': { content: '""', position: 'absolute', left: '4px', top: '0', bottom: '0', width: '3px' },
    '.cm-marks .cm-gutterElement:hover::after': { left: '3px', width: '5px' },
    '.cm-mark-added::after': { background: 'var(--add)' },
    '.cm-mark-changed::after': { background: 'var(--t-blue)' },
    '.cm-marks .cm-mark-removed::after': { bottom: 'auto', top: '-4px', height: '8px', width: '8px', borderRadius: '2px', background: 'var(--del)', clipPath: 'polygon(0 0, 100% 50%, 0 100%)' },
    '.cm-oldLines pre': { maxWidth: '720px', maxHeight: '240px', overflow: 'auto', padding: '8px 12px', background: 'var(--del-bg)', fontSize: '12.5px', lineHeight: '20px', tabSize: '4', userSelect: 'text' },
    '.cm-oldLines pre[data-none]': { background: 'none', color: 'var(--fg3)', fontFamily: 'var(--ui)', fontSize: 'var(--small)' },
    '.cm-oldLines footer': { display: 'flex', gap: '4px', padding: '4px' },
    '.cm-oldLines button': { height: '26px', padding: '0 10px', borderRadius: '7px', fontFamily: 'var(--ui)', fontSize: 'var(--small)', fontWeight: '500', color: 'var(--fg2)' },
    '.cm-oldLines button:hover': { background: 'var(--hover)', color: 'var(--fg)' }
  })
]
