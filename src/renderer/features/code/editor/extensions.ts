import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab, redo } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language'
import { closeSearchPanel, findNext, findPrevious, highlightSelectionMatches, search, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search'
import { Compartment, EditorState, type Extension, type StateEffect } from '@codemirror/state'
import { crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, type KeyBinding, keymap, lineNumbers, rectangularSelection } from '@codemirror/view'
import type { Doc } from '../doc'
import { conflicts } from './conflicts'
import { gitMarks } from './git_marks'
import { goToLine } from './go_to_line'
import { findPanel, openFind } from './find_panel'
import { sentLines } from './sent_lines'
import { slashBlocks } from './slash'
import { appearance } from './theme'

/** What is set when the editor comes on screen: the file's language, and the user's choice of wrapping. */
export const languageOf = new Compartment()
export const wrapping = new Compartment()

const undoSteps = new Compartment()
/** On Windows `Ctrl+Shift+Z` redoes, too, as on the other systems and in the rest of Cosmo. */
export const undoKeys: readonly KeyBinding[] = [...historyKeymap, { win: 'Ctrl-Shift-z', run: redo, preventDefault: true }]
/** Takes the undo steps out of an editor: another one of the same text has them. */
export const withoutSteps = (): StateEffect<unknown> => undoSteps.reconfigure([])
/** Gives an editor the undo steps another one of the same text had. */
export const stepsOf = (state: EditorState): StateEffect<unknown> => {
  // Selecting what is selected notes the place with the last step: redoing it comes back here, not to a place in the other editor.
  const steps: unknown = state.update({ selection: state.selection }).state.field(historyField)
  return undoSteps.reconfigure([history(), historyField.init(() => steps)])
}

/** A text keeps its own line ends out of the way: here every line ends with `\n`, also in what is pasted. */
export const plainLines: Extension = [EditorState.lineSeparator.of('\n'), EditorView.clipboardInputFilter.of((text) => text.replace(/\r\n?/g, '\n'))]

const DEEPEST_LOOK = 200
/** How the text indents, from its first indented lines; two spaces when there is none. */
function indentOf(text: string): string {
  const lines = text.slice(0, 20_000).split('\n', DEEPEST_LOOK)
  if (lines.some((line) => line.startsWith('\t'))) return '\t'
  const widths = lines.map((line) => /^ +(?=[^ *])/.exec(line)?.[0].length ?? 0).filter((width) => width > 1)
  return ' '.repeat(widths.length ? Math.min(...widths, 8) : 2)
}

const foldMarker = (open: boolean): HTMLElement => {
  const marker = document.createElement('span')
  marker.className = 'cm-fold'
  marker.toggleAttribute('data-folded', !open)
  return marker
}

/** Everything the editor of a file can do. */
export function editorExtensions(doc: Doc, readOnly: boolean): Extension {
  return [
    plainLines, appearance, EditorState.tabSize.of(4), EditorState.readOnly.of(readOnly),
    lineNumbers(), gitMarks(doc), foldGutter({ markerDOM: foldMarker }), highlightActiveLineGutter(), highlightActiveLine(), highlightSpecialChars(),
    undoSteps.of(history()), drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true), rectangularSelection(), crosshairCursor(),
    indentOnInput(), bracketMatching(), closeBrackets(), highlightSelectionMatches({ minSelectionLength: 2 }),
    // Only the Markdown menu: agents write the code here, so words that pop up while reading are in the way.
    autocompletion({ override: [slashBlocks(doc)], icons: false }),
    search({ top: true, literal: true, createPanel: findPanel, scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: 'center' }) }),
    sentLines, conflicts,
    keymap.of([
      ...closeBracketsKeymap,
      { key: 'Mod-f', run: openFind, scope: 'editor search-panel' },
      { key: 'F3', mac: 'Cmd-g', run: findNext, shift: findPrevious, scope: 'editor search-panel', preventDefault: true },
      { key: 'Escape', run: closeSearchPanel, scope: 'editor search-panel' },
      { key: 'Mod-Shift-l', run: selectSelectionMatches },
      { key: 'Mod-d', run: selectNextOccurrence, preventDefault: true },
      { key: 'Ctrl-g', run: goToLine(doc), preventDefault: true },
      ...defaultKeymap, ...undoKeys, ...foldKeymap, ...completionKeymap, indentWithTab
    ]),
    languageOf.of([]), wrapping.of([])
  ]
}

/** How a text of this file indents; set with its language. */
export const indentation = (text: string): Extension => indentUnit.of(indentOf(text))
