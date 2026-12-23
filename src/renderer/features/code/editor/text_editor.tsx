import { EditorView } from '@codemirror/view'
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import type { EditorSettings } from '../../../../core/editor_settings'
import { languageOfFile } from '../../../lib/highlight'
import { live, useLive } from '../../../lib/ipc'
import { type Doc, OnSide, useDocInfo } from '../doc'
import styles from './editor.module.css'
import { indentation, languageOf, wrapping } from './extensions'
import { setHunks } from './git_marks'
import { showLine } from './go_to_line'
import { inAKeyPress, quickly } from './quick_parser'
import { setSentLines } from './sent_lines'

/** A place to show; another object shows it again. */
export interface Place {
  line: number
  column?: number
}

interface TextEditorProps {
  doc: Doc
  settings: Readonly<EditorSettings>
  place: Place | null
  /** Takes the keyboard when it opens. */
  focus: boolean
  onContextMenu: (event: React.MouseEvent) => void
  children?: ReactNode
}

/** The text of a file, to read and change. */
export function TextEditor({ doc, settings, place, focus, onContextMenu, children }: TextEditorProps) {
  const box = useRef<HTMLDivElement>(null)
  const own = useRef<EditorView>(null)
  const { side, used } = useContext(OnSide)
  const { path, opened, unsaved } = useDocInfo(doc)
  const changes = useLive(live.files.changes, { root: doc.root, path })
  const sent = useLive(live.files.sent, { root: doc.root, path })

  useLayoutEffect(() => {
    const { state, scrollTo } = doc.startOn(side)
    const view = new EditorView({
      state, parent: box.current!, scrollTo: scrollTo as ReturnType<EditorView['scrollSnapshot']> | undefined,
      dispatchTransactions(transactions, from) {
        inAKeyPress(() => from.update(transactions))
        doc.took(transactions, from)
      }
    })
    own.current = view
    doc.addView(view, side)
    return () => {
      doc.removeView(view)
      view.destroy()
    }
  }, [doc, opened, side])
  useLayoutEffect(() => {
    if (used) doc.lead(own.current!)
  }, [doc, opened, used])

  useEffect(() => {
    if (doc.coloured === path) return
    let isCurrent = true
    void Promise.resolve(languageOfFile(path)?.load()).catch(() => undefined).then((language) => {
      if (!isCurrent || !doc.state) return
      doc.coloured = path
      doc.tell(languageOf.reconfigure([language ? quickly(language) : [], indentation(doc.state.doc.sliceString(0, 20_000))]))
    })
    return () => {
      isCurrent = false
    }
  }, [doc, path, opened])
  useLayoutEffect(() => doc.tell(wrapping.reconfigure(settings.word_wrap ? EditorView.lineWrapping : [])), [doc, opened, settings.word_wrap])
  // What git says is of the saved text: while there are edits, the marks move along with them.
  useEffect(() => {
    if (changes && !unsaved && doc.state) doc.tell(setHunks.of(changes.hunks))
  }, [doc, opened, changes, unsaved])
  useEffect(() => {
    if (sent && doc.state) doc.tell(setSentLines.of(sent))
  }, [doc, opened, sent])
  useEffect(() => {
    if (place) showLine(doc, place.line, place.column, own.current)
  }, [doc, opened, place])
  useEffect(() => {
    if (focus) own.current?.focus()
  }, [doc, opened, focus, place])

  return <div ref={box} className={styles.editor} data-testid="code-editor" onFocusCapture={() => own.current && doc.lead(own.current)} onContextMenu={onContextMenu}>{children}</div>
}
