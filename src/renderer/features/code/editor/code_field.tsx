import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentOnInput } from '@codemirror/language'
import { Annotation, Compartment, EditorState, type Extension, Prec, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state'
import { Decoration, type DecorationSet, drawSelection, EditorView, highlightSpecialChars, keymap, lineNumbers as numbers, placeholder as hint } from '@codemirror/view'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { cx } from '../../../kit/cx'
import { languageNamed, languageOfFile } from '../../../lib/highlight'
import styles from './code_field.module.css'
import { indentation, plainLines } from './extensions'
import { inAKeyPress, quickly } from './quick_parser'
import { changesTo } from './text_change'
import { appearance } from './theme'

/** Something to say about a line. */
export interface LineMark {
  line: number
  tone: 'err' | 'wait' | 'info'
  text: string
}

export interface CodeFieldProps {
  value: string
  /** Without it the text can only be read. */
  onChange?: (value: string) => void
  /** A language's name (`markdown`) or a file's. */
  language?: string | null
  lineNumbers?: boolean
  wrap?: boolean
  /** As high as its text; without it, it fills its box and scrolls. */
  grow?: boolean
  /** A line (from 1) to show and mark. */
  line?: number | null
  marks?: readonly LineMark[]
  /** The selected text with its first and last line, null when there is none. */
  onSelect?: (selection: { text: string; start: number; line: number } | null) => void
  onSave?: () => void
  /** More keys, before the editor's own; a handler that returns false leaves the key to it. */
  keys?: Readonly<Record<string, (view: EditorView) => boolean>>
  placeholder?: string
  /** Takes the keyboard when it comes; with a point, the cursor goes there. */
  autoFocus?: boolean | { x: number; y: number }
  /** For screen readers. */
  name?: string
  className?: string
}

const fromOutside = Annotation.define<boolean>()
const setMarks = StateEffect.define<{ line: number | null; marks: readonly LineMark[] }>()
const marked = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, { changes, effects, newDoc }) {
    const set = effects.find((effect) => effect.is(setMarks))?.value as { line: number | null; marks: readonly LineMark[] } | undefined
    if (!set) return value.map(changes)
    const all = [...set.marks.map(({ line, tone, text }) => ({ line, spec: { class: styles[tone], attributes: { 'data-tip': text } } })), ...(set.line ? [{ line: set.line, spec: { class: styles.shown } }] : [])]
    const made = new RangeSetBuilder<Decoration>()
    for (const { line, spec } of all.filter(({ line }) => line >= 1 && line <= newDoc.lines).sort((a, b) => a.line - b.line)) {
      const { from } = newDoc.line(line)
      made.add(from, from, Decoration.line(spec))
    }
    return made.finish()
  },
  provide: (field) => EditorView.decorations.from(field)
})
const NO_MARKS: readonly LineMark[] = []

/** A text to read or write with an editor's comforts, which the component around it keeps. A file is edited in `FileView`. */
export function CodeField({ value, onChange, language = null, lineNumbers = false, wrap = true, grow = false, line = null, marks = NO_MARKS, onSelect, onSave, keys, placeholder, autoFocus, name, className }: CodeFieldProps) {
  const box = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const coloured = useRef(new Compartment())
  const options = useRef(new Compartment())
  /** The text as it was last given or told: the same one again needs no comparing. */
  const agreed = useRef(value)
  const latest = useRef({ onChange, onSelect, onSave, keys })
  useLayoutEffect(() => {
    latest.current = { onChange, onSelect, onSave, keys }
  })
  const readOnly = !onChange
  const chosen: Extension = [
    lineNumbers ? numbers() : [], wrap ? EditorView.lineWrapping : [], EditorState.readOnly.of(readOnly), placeholder ? hint(placeholder) : [],
    name ? EditorView.contentAttributes.of({ 'aria-label': name }) : []
  ]

  useLayoutEffect(() => {
    const save = (): boolean => (latest.current.onSave?.(), Boolean(latest.current.onSave))
    const made = new EditorView({
      parent: box.current!,
      dispatchTransactions: (transactions, own) => inAKeyPress(() => own.update(transactions)),
      state: EditorState.create({
        doc: value,
        extensions: [
          plainLines, appearance, EditorState.tabSize.of(4), highlightSpecialChars(), history(), drawSelection(), indentOnInput(), bracketMatching(), closeBrackets(), marked,
          Prec.highest(keymap.of(Object.keys(keys ?? {}).map((key) => ({ key, run: (own) => latest.current.keys?.[key]?.(own) ?? false })))),
          keymap.of([{ key: 'Mod-s', run: save, preventDefault: true }, ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...(readOnly ? [] : [indentWithTab])]),
          coloured.current.of([]), options.current.of(chosen),
          EditorView.updateListener.of(({ state, docChanged, selectionSet, transactions }) => {
            if (docChanged && !transactions.some((transaction) => transaction.annotation(fromOutside))) latest.current.onChange?.((agreed.current = state.doc.toString()))
            if (!selectionSet || !latest.current.onSelect) return
            const { from, to, empty } = state.selection.main
            latest.current.onSelect(empty ? null : { text: state.sliceDoc(from, to), start: state.doc.lineAt(from).number, line: state.doc.lineAt(to).number })
          })
        ]
      })
    })
    view.current = made
    if (autoFocus) made.focus()
    if (typeof autoFocus === 'object') made.dispatch({ selection: { anchor: made.posAtCoords(autoFocus, false) } })
    return () => {
      view.current = null
      made.destroy()
    }
    // What can change is set by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useLayoutEffect(() => {
    if (value === agreed.current) return
    agreed.current = value
    const changes = changesTo(view.current!.state.doc, value)
    if (changes.length) view.current!.dispatch({ changes, annotations: fromOutside.of(true) })
  }, [value])
  useLayoutEffect(() => {
    view.current!.dispatch({ effects: options.current.reconfigure(chosen) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineNumbers, wrap, readOnly, placeholder, name])
  useEffect(() => {
    let isCurrent = true
    const found = language === null ? null : /[./]/.test(language) ? languageOfFile(language) : languageNamed(language)
    void Promise.resolve(found?.load()).catch(() => undefined).then((support) => {
      if (isCurrent) view.current?.dispatch({ effects: coloured.current.reconfigure([support ? quickly(support) : [], indentation(view.current.state.doc.sliceString(0, 20_000))]) })
    })
    return () => {
      isCurrent = false
    }
  }, [language])
  // Again with the text: a mark is about a line of the text it came with.
  useEffect(() => view.current!.dispatch({ effects: setMarks.of({ line, marks }) }), [line, marks, value])
  useEffect(() => {
    const { doc } = view.current!.state
    if (line) view.current!.dispatch({ effects: EditorView.scrollIntoView(doc.line(Math.min(Math.max(1, line), doc.lines)).from, { y: 'center' }) })
  }, [line])

  return <div ref={box} className={cx(styles.field, grow && styles.grow, className)} data-context={onSave ? 'editor' : undefined} />
}
