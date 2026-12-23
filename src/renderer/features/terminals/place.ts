import type { MouseEvent } from 'react'
import { create } from 'zustand'
import { Pane } from '../../../core/panes'
import type { TerminalTab } from '../../../shared/terminals'

/** What the user looks at among the terminals of a workspace: the panes in the order they were last used, the active one first. */
interface Look {
  recent: readonly string[]
  /** The panes that fill their tab for now. */
  zoomed: readonly string[]
  /** Goes up when the active pane is to have the keyboard again. */
  focus: number
}
const FRESH: Look = { recent: [], zoomed: [], focus: 1 }
const REMEMBERED = 40
const saved = (root: string): string => `terminals ${root}`

const useLooks = create<Readonly<Record<string, Look>>>(() => ({}))

function read(root: string): Look {
  const kept = localStorage.getItem(saved(root))
  return kept ? { ...FRESH, recent: (JSON.parse(kept) as unknown[]).filter((id) => typeof id === 'string') } : FRESH
}
const first = new Map<string, Look>()
/** As it was left, also by an earlier Cosmo. */
function lookOf(all: Readonly<Record<string, Look>>, root: string): Look {
  const now = all[root]
  if (now) return now
  if (!first.has(root)) first.set(root, read(root))
  return first.get(root)!
}
const change = (root: string, make: (look: Look) => Partial<Look>): void => useLooks.setState((all) => {
  const look = lookOf(all, root)
  return { [root]: { ...look, ...make(look) } }
})

export const useLook = (root: string): Look => useLooks((all) => lookOf(all, root))
export const currentLook = (root: string): Look => lookOf(useLooks.getState(), root)

/** Makes a pane the active one. */
export function activate(root: string, id: string, keyboard = true): void {
  const look = currentLook(root)
  if (look.recent[0] === id && !keyboard) return
  change(root, ({ recent, focus }) => ({ recent: [id, ...recent.filter((other) => other !== id)].slice(0, REMEMBERED), focus: keyboard ? focus + 1 : focus }))
  localStorage.setItem(saved(root), JSON.stringify(currentLook(root).recent))
}
/** The active pane gets the keyboard again: a menu closed, a name was given. */
export const refocus = (root: string): void => change(root, ({ focus }) => ({ focus: focus + 1 }))
/** A press on a head, its tabs and its buttons leaves the keyboard with the terminal. */
export function keepKeyboard(event: MouseEvent): void {
  const target = event.target as Element
  if (target.closest('header') && !target.closest('input')) event.preventDefault()
}
export const setZoomed = (root: string, id: string, on: boolean): void => change(root, ({ zoomed }) => ({ zoomed: on ? [...zoomed.filter((other) => other !== id), id] : zoomed.filter((other) => other !== id) }))

export const tabOf = (tabs: readonly TerminalTab[], id: string): TerminalTab | undefined => tabs.find((tab) => Pane.contains(tab, id))
/** What a tab is called by here: its first pane. */
export const leadOf = (tab: Pane): string => Pane.terminals(tab)[0]!

/** The active pane: the last used one that is still there, else the first of all. */
export function activeOf(tabs: readonly TerminalTab[], recent: readonly string[]): string | null {
  const there = new Set(tabs.flatMap(Pane.terminals))
  return recent.find((id) => there.has(id)) ?? (tabs[0] ? leadOf(tabs[0]) : null)
}
/** The pane of a tab that was used last. */
export const lastIn = (tab: Pane, recent: readonly string[]): string => recent.find((id) => Pane.contains(tab, id)) ?? leadOf(tab)

/** The tabs in the order they were last used; those never looked at come after, as they stand. */
export function byUse(tabs: readonly TerminalTab[], recent: readonly string[]): TerminalTab[] {
  const used = [...new Set(recent.flatMap((id) => tabOf(tabs, id) ?? []))]
  return [...used, ...tabs.filter((tab) => !used.includes(tab))]
}

/** Which pane is next after the active one went: beside it in its tab, else in the tab that has its place. */
export function afterClose(before: readonly TerminalTab[], now: readonly TerminalTab[], gone: string, recent: readonly string[]): string | null {
  const at = before.findIndex((tab) => Pane.contains(tab, gone))
  const beside = at < 0 ? [] : Pane.terminals(before[at]!).filter((id) => id !== gone)
  const same = now.find((tab) => beside.some((id) => Pane.contains(tab, id)))
  const next = same ?? now[Math.min(Math.max(at, 0), now.length - 1)]
  return next ? lastIn(next, recent) : null
}

/** The next tab in a direction, round at the ends. `kind` leaves out the others. */
export function stepTab(tabs: readonly TerminalTab[], active: string, by: 1 | -1, kind?: (tab: TerminalTab) => boolean): TerminalTab | null {
  const at = tabs.findIndex((tab) => Pane.contains(tab, active))
  for (let away = 1; away < tabs.length; away++) {
    const tab = tabs[(at + by * away + tabs.length * away) % tabs.length]!
    if (!kind || kind(tab)) return tab
  }
  return null
}
