import { syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tokens } from '../../../lib/highlight'

const look = EditorView.theme({
  '&': { height: '100%', background: 'transparent', color: 'var(--t-fg)', fontSize: '12.5px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '20px', overflow: 'auto' },
  '.cm-content': { padding: '8px 0 40vh', cursor: 'text', caretColor: 'var(--fg)', fontVariantLigatures: 'none' },
  '.cm-line': { padding: '0 24px 0 6px' },
  '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--fg)', marginLeft: '-1px' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { background: 'color-mix(in srgb, var(--t-blue) 24%, transparent)' },
  '&:not(.cm-focused) .cm-selectionBackground': { background: 'var(--active)' },
  '.cm-activeLine': { background: 'color-mix(in srgb, var(--fg) 3.5%, transparent)' },
  '.cm-selectionMatch': { background: 'color-mix(in srgb, var(--t-blue) 13%, transparent)', borderRadius: '2px' },
  '.cm-searchMatch': { background: 'color-mix(in srgb, var(--t-orange) 26%, transparent)', borderRadius: '2px' },
  '.cm-searchMatch-selected': { background: 'color-mix(in srgb, var(--t-orange) 55%, transparent)' },
  '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': { background: 'var(--active)', borderRadius: '2px' },
  '.cm-placeholder': { color: 'var(--fg3)' },
  '.cm-specialChar': { color: 'var(--err)' },

  '.cm-gutters': { background: 'var(--sheet)', color: 'var(--fg4)', border: '0' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '44px', padding: '0 6px 0 16px', fontVariantNumeric: 'tabular-nums' },
  '.cm-activeLineGutter': { background: 'transparent', color: 'var(--fg2)' },
  '.cm-foldGutter .cm-gutterElement': { width: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  '.cm-foldPlaceholder': { background: 'var(--active)', border: '0', borderRadius: '4px', color: 'var(--fg2)', padding: '0 6px', margin: '0 4px' },

  '.cm-panels': { background: 'transparent', color: 'inherit', border: '0' },
  '.cm-panels-top': { position: 'absolute', top: '8px', right: '20px', left: 'auto', border: '0', zIndex: '5' },

  '.cm-tooltip': { border: '0', borderRadius: '10px', background: 'var(--raised)', color: 'var(--fg)', boxShadow: 'var(--shadow-pop)', overflow: 'hidden', zIndex: '20' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--ui)', fontSize: 'var(--base)', maxHeight: '320px', minWidth: '240px', padding: '4px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { display: 'flex', alignItems: 'center', gap: '12px', height: '30px', padding: '0 8px', borderRadius: '6px' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { background: 'var(--sel)', color: 'var(--fg)' },
  '.cm-completionLabel': { flex: '1' },
  '.cm-completionDetail': { margin: '0', fontStyle: 'normal', fontFamily: 'var(--mono)', fontSize: 'var(--small)', color: 'var(--fg3)' }
})

/** The app's colours: they follow the theme on their own. */
export const appearance: Extension = [look, syntaxHighlighting(tokens)]
