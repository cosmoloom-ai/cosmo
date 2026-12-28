import { createContext, useContext, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { type Chord, chordId, parseChord, pressId, showChord } from '../../shared/chord'
import { type CommandId, defaultChords, isCommand, SHORTCUTS, type ShortcutContext } from '../../shared/shortcuts'

export const MAC = window.cosmo.platform === 'darwin'

/**
 * Where a command is offered: by the page, inside a dialog, or by the window (opening a dialog, quitting). While a dialog
 * is open the page under it hears nothing; while a question is open, neither does the window.
 */
export const CommandLayer = createContext<'page' | 'dialog' | 'window'>('page')

/** Of two views of the same kind beside each other, only the one that is worked in hears the commands. */
export const CommandsHeard = createContext(true)

/** What runs a command: the newest view that offers it. Returning `false` leaves it to the one before. */
type Run = (payload: unknown) => unknown
interface Handler {
  run: Run
  layer: 'page' | 'dialog' | 'window'
}
const handlers = new Map<string, Handler[]>()

/** Offers a command while the component is on screen. The shortcut, the palette and the menus all run it by its id. */
export function useCommand(id: CommandId | FixedCommand, run: Run, enabled = true): void {
  const layer = useContext(CommandLayer)
  const isOffering = useContext(CommandsHeard) && enabled
  const latest = useRef(run)
  useLayoutEffect(() => {
    latest.current = run
  })
  useEffect(() => {
    if (!isOffering) return
    const handler: Handler = { run: (payload) => latest.current(payload), layer }
    handlers.set(id, [...(handlers.get(id) ?? []), handler])
    return () => void handlers.set(id, handlers.get(id)!.filter((other) => other !== handler))
  }, [id, isOffering, layer])
}

/** What the system expects of every window, whatever is open in it. */
const ALWAYS = new Set(['app.quit', 'window.minimize'])

/** The handlers that may run now, the newest first. */
function within(id: string): Handler[] {
  const list = (handlers.get(id) ?? []).toReversed()
  if (ALWAYS.has(id)) return list
  if (document.querySelector('dialog[data-question]:modal')) return list.filter(({ layer }) => layer === 'dialog')
  return document.querySelector('dialog:modal') ? list.filter(({ layer }) => layer !== 'page') : list
}

/** What comes from outside of the window: a notification of the system, the menu bar, a folder given to Cosmo, a window of its own. */
export const FROM_OUTSIDE: ReadonlySet<string> = new Set<FixedCommand>(['workspace.show', 'session.show', 'notifications.open', 'page.show', 'overlay.show'])

/** Runs a command; `false` when nothing on screen offers it. */
export const runCommand = (id: string, payload: unknown = null): boolean => within(id).some(({ run }) => run(payload) !== false)
export const isOffered = (id: string): boolean => within(id).length > 0

/** Commands whose keys cannot be changed (the numbered workspaces and sessions, the user's own commands), and what only the main process asks for. */
export type FixedCommand = 'workspace.select' | 'session.select' | 'custom.run' | 'workspace.show' | 'page.show' | 'page.back' | 'overlay.show' | 'session.show' | 'notifications.open' | 'keys.press' | 'browser.focused' | 'browser.show' | 'chat.show'

interface Binding {
  command: string
  payload?: unknown
  context?: ShortcutContext
}
/** The user's changes, from `keybindings.json`: chords by command id, and commands of their own. */
export interface KeyOverrides {
  chords: Readonly<Record<string, readonly Chord[]>>
  custom: readonly { chord: Chord; label: string }[]
}

let overrides: KeyOverrides = { chords: {}, custom: [] }
let bindings = bind()

function bind(): Map<string, Binding[]> {
  const table = new Map<string, Binding[]>()
  const add = (chord: Chord, binding: Binding): void => {
    const id = chordId(chord, MAC)
    table.set(id, [...(table.get(id) ?? []), binding])
  }
  overrides.custom.forEach(({ chord }, i) => add(chord, { command: 'custom.run', payload: i }))
  for (const shortcut of SHORTCUTS) {
    for (const chord of chordsOf(shortcut.id)) add(chord, { command: shortcut.id, context: 'context' in shortcut ? shortcut.context : undefined })
  }
  for (let n = 1; n <= 9; n++) {
    add(parseChord(`Mod+${n}`), { command: 'workspace.select', payload: n - 1 })
    add(parseChord(MAC ? `Ctrl+${n}` : `Alt+${n}`), { command: 'session.select', payload: n - 1 })
  }
  return table
}

export function setKeyOverrides(next: KeyOverrides): void {
  overrides = next
  bindings = bind()
  for (const listener of listeners) listener()
}
export const currentOverrides = (): KeyOverrides => overrides
const listeners = new Set<() => void>()
const onKeys = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Draws the component again whenever keys change, for one that shows many of them (`chordsOf`, `keyGroups`, `alsoDoes`). */
export const useKeyChanges = (): void => void useSyncExternalStore(onKeys, currentOverrides)

/** A command's first key as it is shown (`Cmd K`); `null` when it has none. */
export const useKeys = (id: CommandId): string | null => useSyncExternalStore(onKeys, () => {
  const [chord] = chordsOf(id)
  return chord ? showChord(chord, MAC) : null
})

/** The keys that run a command now. */
export function chordsOf(id: CommandId): readonly Chord[] {
  const shortcut = SHORTCUTS.find((s) => s.id === id)!
  return overrides.chords[id] ?? defaultChords(shortcut, MAC)
}

/** Commands that turn something on and off run once per press, however long the key is held. */
const REPEATS = new Set(['agent.next', 'agent.previous', 'tab.next', 'tab.previous', 'browser.nextTab', 'browser.previousTab', 'tab.nextAllTypes', 'tab.previousAllTypes', 'tab.nextSameType', 'tab.previousSameType',
  'pane.next', 'pane.previous', 'pane.focusLeft', 'pane.focusRight', 'pane.focusUp', 'pane.focusDown', 'pane.resizeLeft', 'pane.resizeRight', 'pane.resizeUp', 'pane.resizeDown'])

/**
 * Off macOS a plain Ctrl+letter belongs to the program in a terminal (Ctrl+K kills a line, Ctrl+W deletes a word), and Ctrl+Shift+F
 * finds in the terminal itself, not in the files of the project.
 */
const belongsToTerminal = (event: KeyboardEvent): boolean =>
  !MAC && event.ctrlKey && !event.altKey && !event.metaKey && (event.shiftKey ? event.code === 'KeyF' : /^(Key[A-Z]|Backslash)$/.test(event.code))

/** The contexts around an element, nearest first (`data-context="tabs"`); outside of all, that of a page with nothing else in it (`data-context-alone`). */
function contextsOf(element: Element | null): string[] {
  const found: string[] = []
  for (let at = element?.closest<HTMLElement>('[data-context]'); at; at = at.parentElement?.closest<HTMLElement>('[data-context]')) found.push(...at.dataset.context!.split(' '))
  const alone = found.length === 0 && document.querySelector<HTMLElement>('[data-context-alone]')?.dataset.contextAlone
  return alone ? [alone] : found
}

let recorder: ((event: KeyboardEvent) => void) | null = null
/** Sends every key to `next` alone, so a shortcut that is being recorded runs nothing. Returns what ends it. */
export function recordKeys(next: (event: KeyboardEvent) => void): () => void {
  recorder = next
  return () => {
    if (recorder === next) recorder = null
  }
}

/** Listens for shortcuts, before the element with the keyboard sees the key. */
export function installShortcuts(): void {
  window.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (recorder) {
      event.preventDefault()
      event.stopPropagation()
      return recorder(event)
    }
    const id = pressId(event)
    const found = id && bindings.get(id)
    if (!found) return
    const target = event.target as Element | null
    const contexts = contextsOf(target)
    const inTerminal = target?.closest('.xterm') !== null && belongsToTerminal(event)
    const near = found
      .filter(({ context, command }) => (context ? contexts.includes(context) : true) && !(inTerminal && context !== 'terminal' && command !== 'custom.run'))
      .sort((a, b) => rank(a, contexts) - rank(b, contexts))
    for (const { command, payload } of near) {
      const held = event.repeat && isCommand(command) && !REPEATS.has(command)
      if (!(held ? isOffered(command) : runCommand(command, payload))) continue
      event.preventDefault()
      event.stopPropagation()
      return
    }
  }, true)
}
/** The nearest context's key wins, then the ones that work everywhere. */
const rank = ({ context }: Binding, contexts: string[]): number => (context ? contexts.indexOf(context) : contexts.length)
