import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, SearchQuery, setSearchQuery } from '@codemirror/search'
import { type Command, EditorView, type Panel, runScopeHandlers, type ViewUpdate } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Button, IconButton } from '../../../kit/button'
import { Field } from '../../../kit/field'
import { Fold } from '../../../kit/fold'
import { leave } from '../../../kit/leave'
import { t } from '../../../lib/i18n'
import styles from './find_panel.module.css'
import { TextToggle } from './text_toggle'

/** Counting stops here: more is as good as many. */
const MOST = 999
const COUNT_MS = 80

/** The matches of a search, and which one is selected (from 1; 0: none). */
function count({ state }: EditorView, query: SearchQuery): { all: number; at: number } {
  let [all, at] = [0, 0]
  if (!query.valid) return { all, at }
  const { from, to } = state.selection.main
  const matches = query.getCursor(state)
  for (let next = matches.next(); !next.done && all <= MOST; next = matches.next()) {
    all++
    if (next.value.from === from && next.value.to === to) at = all
  }
  return { all, at }
}

/** The first match from a place on, else the first in the text. */
function firstFrom({ state }: EditorView, query: SearchQuery, from: number): { from: number; to: number } | null {
  const after = query.getCursor(state, from).next()
  const found = after.done ? query.getCursor(state).next() : after
  return found.done ? null : found.value
}

type Listener = (update: ViewUpdate) => void

function FindPanel({ view, listen }: { view: EditorView; listen: (listener: Listener) => () => void }) {
  const [query, setQuery] = useState(() => getSearchQuery(view.state))
  const [found, setFound] = useState<{ all: number; at: number } | null>(null)
  const [replaces, setReplaces] = useState(Boolean(query.replace))
  /** Where the search began: while the words are written, the first match from here is shown. */
  const from = useRef(view.state.selection.main.from)

  useEffect(() => {
    let timer = 0
    const recount = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setFound(count(view, getSearchQuery(view.state))), COUNT_MS)
    }
    recount()
    const stop = listen(({ state, docChanged, selectionSet, transactions }) => {
      const isNew = transactions.some(({ effects }) => effects.some((effect) => effect.is(setSearchQuery)))
      if (isNew) setQuery(getSearchQuery(state))
      if (docChanged || selectionSet || isNew) recount()
    })
    return () => {
      stop()
      window.clearTimeout(timer)
    }
  }, [view, listen])

  const search = (change: Partial<Pick<SearchQuery, 'search' | 'caseSensitive' | 'regexp' | 'wholeWord' | 'replace'>>): void => {
    const { search: text, caseSensitive, regexp, wholeWord, replace } = query
    const next = new SearchQuery({ search: text, caseSensitive, regexp, wholeWord, replace, literal: true, ...change })
    const match = next.valid && !('replace' in change) ? firstFrom(view, next, from.current) : null
    view.dispatch({ effects: [setSearchQuery.of(next), ...(match ? [EditorView.scrollIntoView(match.from, { y: 'nearest', yMargin: 80 })] : [])], ...(match && { selection: { anchor: match.from, head: match.to } }) })
  }
  const wrong = query.search !== '' && !query.valid
  const said = wrong ? t('search.bad_regex') : !query.search || !found ? '' : found.all > MOST ? `${MOST}+` : found.at ? t('code.find_at', { n: found.at, all: found.all }) : String(found.all)
  return (
    <div
      className={styles.panel} data-testid="find-panel"
      onKeyDown={(event) => {
        // The editor's own keys for a search: the next match, away with it.
        if (event.nativeEvent.isComposing || !runScopeHandlers(view, event.nativeEvent, 'search-panel')) return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <IconButton icon={replaces ? 'chevron-down' : 'chevron-right'} size={24} iconSize={13} tip={t('search.replace_toggle')} aria-expanded={replaces} hidden={view.state.readOnly} onClick={() => setReplaces(!replaces)} />
      <div className={styles.rows}>
        <div className={styles.row}>
          <Field
            small value={query.search} invalid={wrong} placeholder={t('code.find')} aria-label={t('code.find')} main-field="true" onChange={(text) => search({ search: text })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              ;(event.shiftKey ? findPrevious : findNext)(view)
            }}
            end={<>
              <TextToggle on={query.caseSensitive} label="Aa" tip={t('search.case')} onChange={(caseSensitive) => search({ caseSensitive })} />
              <TextToggle on={query.wholeWord} label="ab" underlined tip={t('search.word')} onChange={(wholeWord) => search({ wholeWord })} />
              <TextToggle on={query.regexp} label=".*" tip={t('search.regex')} onChange={(regexp) => search({ regexp })} />
            </>}
          />
          <span className={styles.count} data-none={found?.all === 0 || wrong || undefined} role="status">{said}</span>
          <IconButton icon="arrow-up" size={24} iconSize={13} tip={t('code.find_previous')} disabled={!found?.all} onClick={() => findPrevious(view)} />
          <IconButton icon="arrow-down" size={24} iconSize={13} tip={t('code.find_next')} disabled={!found?.all} onClick={() => findNext(view)} />
          <IconButton icon="x" size={24} iconSize={13} tip={t('common.close')} onClick={() => closeSearchPanel(view)} />
        </div>
        <Fold open={replaces && !view.state.readOnly} className={styles.row}>
          <Field small value={query.replace} placeholder={t('search.replace')} aria-label={t('search.replace')} onChange={(replace) => search({ replace })} onEnter={() => replaceNext(view)} />
          <Button small kind="ghost" disabled={!found?.all} onClick={() => replaceNext(view)}>{t('search.replace_one')}</Button>
          <Button small kind="ghost" disabled={!found?.all} onClick={() => replaceAll(view)}>{t('search.replace_all')}</Button>
        </Fold>
      </div>
    </div>
  )
}

let isOpening = false
/**
 * Opens the search. Its field has the keyboard before the next key comes: a letter that still went to the text would take the place of
 * all that is selected there.
 */
export const openFind: Command = (view) => {
  isOpening = true
  try {
    return openSearchPanel(view)
  } finally {
    isOpening = false
  }
}

/** The search over the editor's text. It is also there again with a text that was searched when it was last on screen. */
export function findPanel(view: EditorView): Panel {
  const dom = document.createElement('div')
  dom.className = 'cm-search'
  const listeners = new Set<Listener>()
  const root = createRoot(dom)
  const focus = (): void => {
    const field = dom.querySelector<HTMLInputElement>('[main-field]')
    field?.focus()
    field?.select()
  }
  const draw = (): void => root.render(<FindPanel view={view} listen={(listener) => (listeners.add(listener), () => listeners.delete(listener))} />)
  const takesKeyboard = isOpening
  if (!takesKeyboard) draw()
  return {
    dom, top: true,
    mount() {
      if (!takesKeyboard) return
      flushSync(draw)
      focus()
    },
    update: (update) => listeners.forEach((listener) => listener(update)),
    // React may be drawing right now: what took the panel away can be a click in it.
    destroy() {
      const editor = dom.closest('.cm-editor')
      if (editor && dom.firstElementChild) leave(dom.firstElementChild as HTMLElement, editor)
      setTimeout(() => root.unmount())
    }
  }
}
