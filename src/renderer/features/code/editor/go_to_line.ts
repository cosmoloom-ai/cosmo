import { EditorView, type Command } from '@codemirror/view'
import { flushSync } from 'react-dom'
import { create } from 'zustand'
import type { Doc, Side } from '../doc'

/** The editor whose status line asks for a line to go to. */
export const useGoToLine = create<{ doc: Doc | null; side: Side }>(() => ({ doc: null, side: 0 }))
export const goToLine = (doc: Doc): Command => (view) => {
  // The field has the keyboard before the next key comes: a digit in the text would take the place of what is selected.
  flushSync(() => useGoToLine.setState({ doc, side: doc.sideOf(view) }))
  document.querySelector<HTMLInputElement>('[data-go-to-line]')?.focus()
  return true
}

/** Puts the cursor on a line and shows it in the middle; places that are not there become the nearest one. */
export function showLine(doc: Doc, line: number, column = 1, view = doc.view): void {
  if (!doc.state) return
  const text = doc.state.doc
  const target = text.line(Math.min(Math.max(1, line), text.lines))
  const at = Math.min(target.from + Math.max(1, column) - 1, target.to)
  const place = { selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) }
  if (view) view.dispatch(place)
  else doc.dispatch(place)
}
