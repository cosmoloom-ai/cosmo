import { useEffect, useMemo, useState } from 'react'
import type { SearchFile, SearchMatch, SearchQuery, SearchState } from '../../../../shared/files'
import { follow, live, RemoteError } from '../../../lib/ipc'
import type { SearchForm } from './search_state'

const WAIT_MS = 250
/** Found files are drawn this often while they come in. */
const DRAW_MS = 60

export interface Results extends SearchState {
  /** What was searched for; null: nothing. */
  query: SearchQuery | null
  error: RemoteError | null
}
const NONE: Results = { files: [], total: 0, truncated: false, done: true, query: null, error: null }

const queryOf = (root: string, { scope, query, case_sensitive, whole_word, regex, include, exclude }: SearchForm): SearchQuery =>
  ({ root, scope, query, case_sensitive, whole_word, regex, include, exclude })

/** Follows a search while the panel is there. The last results stay until the first new ones are in. */
export function useSearch(root: string, form: SearchForm, again: number): Results {
  const [results, setResults] = useState<Results>(NONE)
  const id = JSON.stringify(queryOf(root, form))
  useEffect(() => {
    const query = JSON.parse(id) as SearchQuery
    if (!query.query) return setResults(NONE)
    let stop = (): void => {}
    let drawing = 0
    const timer = window.setTimeout(() => {
      let state: Results = { ...NONE, done: false, query }
      const draw = (): void => {
        window.clearTimeout(drawing)
        drawing = 0
        setResults(state)
      }
      stop = follow(live.fileSearch.text, query, (update) => {
        if ('error' in update) state = { ...NONE, query, error: new RemoteError(update.error) }
        else if ('set' in update) state = { ...update.set, query, error: null }
        else if ('found' in update.patch) state = { ...state, files: [...state.files, ...update.patch.found] }
        else state = { ...state, ...update.patch.done, done: true }
        if (state.done || state.error) draw()
        else if (state.files.length) drawing ||= window.setTimeout(draw, DRAW_MS)
      })
    }, WAIT_MS)
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(drawing)
      stop()
    }
  }, [id, again])
  return results
}

export type ResultRow = { kind: 'file'; file: SearchFile; folded: boolean } | { kind: 'match'; file: SearchFile; match: SearchMatch; index: number }

export const useRows = (files: readonly SearchFile[], folded: ReadonlySet<string>): ResultRow[] => useMemo(() => files.flatMap((file): ResultRow[] => {
  const isFolded = folded.has(file.path)
  return [{ kind: 'file', file, folded: isFolded }, ...(isFolded ? [] : file.matches.map((match, index): ResultRow => ({ kind: 'match', file, match, index })))]
}), [files, folded])

/** How much of a line stands before its match: the match is always in view. */
const BEFORE = 10
const LONGEST = 240

/** A line's text cut to what a row can show, in three parts. */
export function parts({ text, start, end }: SearchMatch): [before: string, match: string, after: string] {
  const before = text.slice(0, start).trimStart()
  return [before.length > BEFORE + 4 ? `…${before.slice(-BEFORE)}` : before, text.slice(start, end).slice(0, LONGEST), text.slice(end, end + LONGEST)]
}
