import { create } from 'zustand'
import type { CodeView } from '../../../shared/files'
import { api } from '../../lib/ipc'
import { keepOpen, onDocMoved, type Side } from './doc'
import { isWithin } from './kinds'
import { showOtherMode } from './modes'

/** An open file. One that was only looked at (`kept` is false) makes room for the next. */
export interface Tab {
  id: number
  path: string
  kept: boolean
}
/** Where to look in the active file; another object looks again. */
export interface Target {
  tab: number
  line: number
  column?: number
}

/** The Code page of a workspace. */
export interface CodeState {
  /** What was open at the last start has been read. */
  ready: boolean
  tabs: readonly Tab[]
  /** The file the user works in. */
  active: number | null
  /** The side it is on. */
  side: Side
  /** The file beside it; it may be the same one. */
  other: number | null
  /** The active file is the right one of the two. */
  isRight: boolean
  /** Open folders of the tree. */
  open: ReadonlySet<string>
  recent: readonly string[]
  /** The row of the tree with the keyboard. */
  picked: string | null
  panel: 'files' | 'search'
  target: Target | null
  /** The active file takes the keyboard: it was opened to be written in. */
  focus: boolean
}

const EMPTY: CodeState = { ready: false, tabs: [], active: null, side: 0, other: null, isRight: false, open: new Set(), recent: [], picked: null, panel: 'files', target: null, focus: false }
const MOST_RECENT = 50
const SAVE_MS = 400

const useStates = create<Readonly<Record<string, CodeState>>>(() => ({}))
export const useCode = <T>(root: string, pick: (state: CodeState) => T): T => useStates((states) => pick(states[root] ?? EMPTY))
export const codeOf = (root: string): CodeState => useStates.getState()[root] ?? EMPTY

let lastId = 0
const saving = new Map<string, number>()
const reading = new Map<string, Promise<void>>()

export function setCode(root: string, change: Partial<CodeState>): void {
  const before = codeOf(root)
  const next = { ...before, ...change }
  useStates.setState({ [root]: next })
  if (next.tabs !== before.tabs) keepOpen(root, new Set(next.tabs.map(({ path }) => path)))
  if (next.ready && (['tabs', 'active', 'other', 'isRight', 'open', 'recent'] as const).some((key) => next[key] !== before[key])) save(root)
}

function save(root: string): void {
  window.clearTimeout(saving.get(root))
  saving.set(root, window.setTimeout(() => {
    const { tabs, active, other, isRight, open, recent } = codeOf(root)
    const pathOf = (id: number | null): string | null => tabs.find((tab) => tab.id === id)?.path ?? null
    const view: CodeView = { tabs: tabs.map(({ path }) => path), active: pathOf(active), other: pathOf(other), is_right: isRight, open: [...open], recent: [...recent] }
    void api.files.saveView(root, view).catch(() => {})
  }, SAVE_MS))
}

/** Reads what was open at the last start, once. What was opened meanwhile stays on top. */
export function loadCode(root: string): Promise<void> {
  const known = reading.get(root)
  if (known) return known
  const read = api.files.view(root).catch((): CodeView => ({ tabs: [], active: null, other: null, is_right: false, open: [], recent: [] })).then((view) => {
    const now = codeOf(root)
    const old = view.tabs.filter((path) => !now.tabs.some((tab) => tab.path === path)).map((path) => ({ id: ++lastId, path, kept: true }))
    const tabs = [...old, ...now.tabs]
    const idOf = (path: string | null): number | null => tabs.find((tab) => tab.path === path)?.id ?? null
    const active = now.active ?? idOf(view.active)
    const other = now.other ?? (active === null ? null : idOf(view.other))
    setCode(root, {
      ready: true, tabs, active, other, isRight: now.other !== null ? now.isRight : other !== null && view.is_right,
      open: new Set([...view.open, ...now.open]), recent: [...new Set([...now.recent, ...view.recent])]
    })
  })
  reading.set(root, read)
  return read
}

interface OpenOptions {
  line?: number
  column?: number
  /** It gets a tab of its own; without it, it takes the place of the last file that was only looked at. */
  keep?: boolean
  /** A tab of its own beside the ones there are: the file that was only looked at stays, too. */
  newTab?: boolean
  focus?: boolean
}

export function openFile(root: string, path: string, { line, column, newTab = false, keep = newTab, focus = false }: OpenOptions = {}): void {
  const { tabs, recent, active, other } = codeOf(root)
  const there = tabs.find((tab) => tab.path === path)
  if (there && there.id === other && there.id !== active) switchSides(root)
  const tab: Tab = there ? { ...there, kept: there.kept || keep } : { id: ++lastId, path, kept: keep }
  const loose = there || newTab ? -1 : tabs.findIndex(({ id, kept }) => !kept && id !== other)
  // A new tab comes after the one on screen.
  const at = tabs.findIndex(({ id }) => id === active) + 1 || tabs.length
  const next = there ? tabs.map((one) => (one === there ? tab : one)) : loose >= 0 ? tabs.with(loose, tab) : tabs.toSpliced(at, 0, tab)
  setCode(root, {
    tabs: next, active: tab.id, recent: [path, ...recent.filter((one) => one !== path)].slice(0, MOST_RECENT), picked: path, focus,
    target: line ? { tab: tab.id, line, column } : null
  })
}

/** Opens a file at the right of the one on screen; when two are beside each other already, in place of the one that is not worked in. */
export function openBeside(root: string, path: string, options: OpenOptions = {}): void {
  const { tabs, active, side, other, isRight } = codeOf(root)
  const before = tabs.find(({ id }) => id === active)
  if (before) {
    if (before.path === path) showOtherMode(root, path, side, side === 0 ? 1 : 0)
    // For a moment the file is on both sides; then the new one comes in here.
    setCode(root, { other: before.id, side: side === 0 ? 1 : 0, isRight: other === null || !isRight })
  }
  openFile(root, path, { ...options, keep: true })
}

/** The user works in the other file now. `focus`: it takes the keyboard. */
export function switchSides(root: string, focus = false): void {
  const { tabs, active, side, other, isRight } = codeOf(root)
  if (other !== null) setCode(root, { active: other, other: active, side: side === 0 ? 1 : 0, isRight: !isRight, picked: tabs.find(({ id }) => id === other)?.path ?? null, target: null, focus })
}

/** Gives the room of one side to the other; the tab stays. */
export function closeSide(root: string, side: Side): void {
  if (codeOf(root).other === null) return
  if (codeOf(root).side === side) switchSides(root)
  setCode(root, { other: null, isRight: false })
}

/** What is on the page, from left to right. */
export const sidesOf = ({ tabs, active, side, other, isRight }: Pick<CodeState, 'tabs' | 'active' | 'side' | 'other' | 'isRight'>): { side: Side; tab: Tab; used: boolean }[] => {
  const [here, there] = [active, other].map((id) => tabs.find((tab) => tab.id === id))
  const used = here ? [{ side, tab: here, used: true }] : []
  const second = there ? [{ side: side === 0 ? 1 as const : 0 as const, tab: there, used: false }] : []
  return isRight ? [...second, ...used] : [...used, ...second]
}

/** Its tab stays: it was changed, or clicked twice. */
export function keepTab(root: string, path: string): void {
  const { tabs } = codeOf(root)
  if (tabs.some((tab) => tab.path === path && !tab.kept)) setCode(root, { tabs: tabs.map((tab) => (tab.path === path ? { ...tab, kept: true } : tab)) })
}

export function showTab(root: string, id: number): void {
  const { tabs, active, other } = codeOf(root)
  const tab = tabs.find((one) => one.id === id)
  if (tab && id === other && id !== active) switchSides(root)
  else if (tab) setCode(root, { active: id, picked: tab.path, target: null, focus: false })
}
/** The next tab comes on the side that is worked in; the file of the other side stays where it is. */
export function stepTab(root: string, step: 1 | -1): void {
  const { tabs, active, other } = codeOf(root)
  const free = tabs.filter(({ id }) => id === active || id !== other)
  if (free.length) showTab(root, free[(free.findIndex(({ id }) => id === active) + step + free.length) % free.length]!.id)
}

/** Closes tabs. Of two files beside each other the one that stays gets the room; of one, its neighbour comes on screen. */
export function closeTabs(root: string, ids: readonly number[]): void {
  const { other, side } = codeOf(root)
  if (other !== null && codeOf(root).active !== other) {
    if (ids.includes(other)) closeSide(root, side === 0 ? 1 : 0)
    else if (ids.includes(codeOf(root).active!)) closeSide(root, side)
  } else if (other !== null && ids.includes(other)) setCode(root, { other: null, isRight: false })
  const { tabs, active } = codeOf(root)
  const left = tabs.filter(({ id }) => !ids.includes(id))
  const at = tabs.findIndex(({ id }) => id === active)
  const next = left.some(({ id }) => id === active) ? active : (tabs.slice(at + 1).find((tab) => left.includes(tab)) ?? tabs.slice(0, Math.max(0, at)).findLast((tab) => left.includes(tab)))?.id ?? null
  setCode(root, { tabs: left, active: next, target: null })
}

export function moveTab(root: string, id: number, before: number | null): void {
  const { tabs } = codeOf(root)
  const tab = tabs.find((one) => one.id === id)
  if (!tab || id === before) return
  const rest = tabs.filter((one) => one !== tab)
  const at = before === null ? rest.length : rest.findIndex((one) => one.id === before)
  setCode(root, { tabs: rest.toSpliced(at, 0, tab) })
}

/** A file or folder has another path now: its tabs and open folders go along. */
export function pathMoved(root: string, from: string, to: string): void {
  const { tabs, open, recent, picked } = codeOf(root)
  const moved = (path: string): string => (isWithin(path, from) ? to + path.slice(from.length) : path)
  setCode(root, {
    tabs: tabs.some(({ path }) => isWithin(path, from)) ? tabs.map((tab) => ({ ...tab, path: moved(tab.path) })) : tabs,
    open: new Set([...open].map(moved)), recent: recent.map(moved), picked: picked && moved(picked)
  })
}
/** It is deleted: nothing stays open for it. */
export function pathGone(root: string, path: string): void {
  const { tabs, open, recent } = codeOf(root)
  closeTabs(root, tabs.filter((tab) => isWithin(tab.path, path)).map(({ id }) => id))
  setCode(root, { open: new Set([...open].filter((folder) => !isWithin(folder, path))), recent: recent.filter((file) => !isWithin(file, path)) })
}
onDocMoved(pathMoved)

export function toggleFolder(root: string, path: string, isOpen = !codeOf(root).open.has(path)): void {
  const open = new Set(codeOf(root).open)
  if (isOpen) open.add(path)
  else open.delete(path)
  setCode(root, { open })
}
/** Opens every folder a path is in. */
export function openAbove(root: string, path: string): void {
  const { open } = codeOf(root)
  const parts = path.split('/').slice(0, -1).map((_part, i, all) => all.slice(0, i + 1).join('/'))
  if (parts.some((folder) => !open.has(folder))) setCode(root, { open: new Set([...open, ...parts]) })
}
