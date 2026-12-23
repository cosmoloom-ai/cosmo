import { create } from 'zustand'
import type { SearchQuery } from '../../../../shared/files'
import { goTo, currentPage, useNav } from '../../../lib/nav'
import { setCode } from '../code_state'

/** What is typed into the search of a project. It stays while the user looks at the results' files. */
export interface SearchForm extends Omit<SearchQuery, 'root'> {
  replace: string
  replaces: boolean
  filters: boolean
  /** Files whose matches are folded. */
  folded: ReadonlySet<string>
}
const EMPTY: SearchForm = { scope: '', query: '', case_sensitive: false, whole_word: false, regex: false, include: '', exclude: '', replace: '', replaces: false, filters: false, folded: new Set() }

const useForms = create<Readonly<Record<string, SearchForm>>>(() => ({}))
export const useSearchForm = (root: string): SearchForm => useForms((forms) => forms[root] ?? EMPTY)
export const setSearchForm = (root: string, change: Partial<SearchForm>): void => useForms.setState((forms) => ({ [root]: { ...EMPTY, ...forms[root], ...change } }))

/** Counts the times the search was asked for: its field takes the keyboard again each time. */
export const useSearchAsked = create<{ times: number }>(() => ({ times: 0 }))

/** Opens the search in files, with something to look for or a folder to look in. */
export function findInFiles(root: string, change: Partial<SearchForm> = {}): void {
  setSearchForm(root, change)
  setCode(root, { panel: 'search' })
  showExplorer(true)
  if (currentPage().place !== 'code' || useNav.getState().root !== root) goTo(useNav.getState().last[`code ${root}`] ?? { place: 'code' }, root)
  useSearchAsked.setState(({ times }) => ({ times: times + 1 }))
}

const WIDTH = 'code explorer width'
const HIDDEN = 'code explorer hidden'
export const EXPLORER = { least: 180, most: 480, normal: 256 } as const

/** The column with the tree and the search, the same in every project. */
export const useExplorer = create<{ width: number; hidden: boolean }>(() => ({ width: Number(localStorage.getItem(WIDTH)) || EXPLORER.normal, hidden: localStorage.getItem(HIDDEN) !== null }))
export function showExplorer(shown: boolean): void {
  if (shown) localStorage.removeItem(HIDDEN)
  else localStorage.setItem(HIDDEN, '1')
  useExplorer.setState({ hidden: !shown })
}
export function setExplorerWidth(width: number): void {
  localStorage.setItem(WIDTH, String(width))
  useExplorer.setState({ width })
}
