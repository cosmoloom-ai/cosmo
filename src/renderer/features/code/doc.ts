import { isolateHistory } from '@codemirror/commands'
import { Annotation, type EditorSelection, EditorState, type StateEffect, type Text, Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { DocumentPatch, DocumentState, Offer, Opened, TextChange } from '../../../shared/files'
import { api, follow, live, RemoteError } from '../../lib/ipc'
import { changesTo } from './editor/text_change'
import { editorExtensions, stepsOf, withoutSteps } from './editor/extensions'

/** A change the main process knows already, or another view of the same file made: it is not sent again. */
const known = Annotation.define<boolean>()

export type OpenedAs = Exclude<Opened, { kind: 'text' }> | { kind: 'text'; readOnly: boolean }

/** What the views of a file show around its text. The object is another one only when something in it changed. */
export interface DocInfo {
  path: string
  /** Null until the file has been read. */
  opened: OpenedAs | null
  disk: DocumentState | null
  /** There are edits that are not on the disk yet. */
  unsaved: boolean
  error: RemoteError | null
}

/** The place of the keyboard in a text, from 1. */
export interface Cursor {
  line: number
  column: number
  /** Characters selected. */
  selected: number
}

/** Two files are beside each other at most. A file that is on both sides has a place of its own in each. */
export type Side = 0 | 1
/** The side something is shown on, and whether that is the one the user works in. */
export const OnSide = createContext<{ side: Side; used: boolean; onClose?: () => void }>({ side: 0, used: true })

/** Where an editor was when it was last on screen. */
interface Place {
  cursor: Cursor
  selection: EditorSelection
  scroll: StateEffect<unknown> | null
}
const START: Cursor = { line: 1, column: 1, selected: 0 }

/** A file nobody shows any more closes after this: going back to it at once finds it as it was. */
const LINGER_MS = 300
/** Files of open tabs that are not on screen keep their undo steps and their place; the ones looked at longest ago give theirs up. */
const MOST_KEPT = 20

const docs = new Map<string, Doc>()
const keyOf = (root: string, path: string): string => `${root}\n${path}`
const kept = new Map<string, ReadonlySet<string>>()

type Moved = (root: string, from: string, to: string) => void
const movedListeners = new Set<Moved>()
/** Tells when an open file got another path. */
export const onDocMoved = (listener: Moved): (() => void) => (movedListeners.add(listener), () => movedListeners.delete(listener))

/**
 * An open file. Every view of it (the editor, a table, a preview) reads and changes this one text. The main process gets each edit at
 * once and does the saving; when the disk holds something else it offers a text, which is taken unless the user typed meanwhile.
 *
 * Two editors may show it at once. What one of them changes the other one takes over. The one that is worked in is the first of
 * `views` and has the undo steps of both: undoing takes back the last change, wherever it was made.
 */
export class Doc {
  info: DocInfo
  /** The text with its undo steps, its selection and what is folded; null while the file is no text. */
  state: EditorState | null = null
  private readonly places = new Map<Side, Place>()

  private id = 0
  private version = 0
  private readonly views: EditorView[] = []
  private readonly sides = new Map<EditorView, Side>()
  private uses = 0
  private closing = 0
  private stop: (() => void) | null = null
  private readonly readers = new Set<() => void>()
  private readonly texts = new Set<() => void>()
  private readonly cursors = new Set<() => void>()
  private asText: { of: Text; text: string } | null = null
  lastUse = 0
  /** The path whose language the text is coloured in. */
  coloured: string | null = null

  constructor(readonly root: string, path: string) {
    this.info = { path, opened: null, disk: null, unsaved: false, error: null }
    this.begin()
    this.linger()
  }

  private begin(): void {
    docs.set(keyOf(this.root, this.path), this)
    this.stop = follow(live.files.document, { root: this.root, path: this.path }, (update) => {
      if ('error' in update) this.set({ error: new RemoteError(update.error) })
      else if ('set' in update) this.open(update.set)
      else this.patch(update.patch)
    })
  }

  get path(): string {
    return this.info.path
  }

  private set(change: Partial<DocInfo>): void {
    this.info = { ...this.info, ...change }
    for (const read of this.readers) read()
  }

  private open(opened: Opened): void {
    this.version = 0
    this.id = 0
    this.state = null
    // Editors of the text before are on screen for a moment more.
    this.views.length = 0
    this.sides.clear()
    this.places.clear()
    this.coloured = null
    if (opened.kind !== 'text') return this.set({ opened, disk: null, unsaved: false, error: null })
    this.id = opened.id
    this.state = EditorState.create({ doc: opened.text, extensions: editorExtensions(this, opened.read_only) })
    this.set({ opened: { kind: 'text', readOnly: opened.read_only }, disk: opened.state, unsaved: this.version > opened.state.saved, error: null })
    for (const read of this.texts) read()
  }

  private patch(patch: DocumentPatch): void {
    if ('state' in patch) this.set({ disk: patch.state, unsaved: this.version > patch.state.saved })
    else if ('offer' in patch) this.offered(patch.offer)
    else {
      const from = this.path
      docs.delete(keyOf(this.root, from))
      docs.set(keyOf(this.root, patch.moved), this)
      this.set({ path: patch.moved })
      for (const listener of movedListeners) listener(this.root, from, patch.moved)
    }
  }

  private offered({ id, text, over }: Offer): void {
    if (over !== this.version || !this.state) return void api.files.answer(this.id, id, null)
    const changes = changesTo(this.state.doc, text)
    if (changes.length) this.dispatch({ changes, annotations: [known.of(true), isolateHistory.of('full'), Transaction.userEvent.of('input.disk')] })
    this.version++
    void api.files.answer(this.id, id, this.version)
  }

  /** The text as one string; the same one until it changes. */
  get text(): string {
    const { doc } = this.state!
    if (this.asText?.of !== doc) this.asText = { of: doc, text: doc.toString() }
    return this.asText.text
  }

  /** Changes the text to `next`: what a view does that shows it as something else (a table, a notebook). */
  replace(next: string, userEvent: string): void {
    const changes = changesTo(this.state!.doc, next)
    if (changes.length) this.dispatch({ changes, userEvent, annotations: isolateHistory.of('full') })
  }

  /** Changes the text, in the editor when it is on screen. */
  dispatch(spec: TransactionSpec): void {
    const [view] = this.views
    if (view) return view.dispatch(spec)
    this.apply(this.state!.update(spec))
  }

  /** The same with a transaction that was made from the state now (an undo). */
  apply(transaction: Transaction): void {
    const [view] = this.views
    if (view) return view.dispatch(transaction)
    this.state = transaction.state
    this.took([transaction], null)
  }

  /** Tells every editor something that is no change of the text: how it is coloured, what git says about its lines. */
  tell(...effects: StateEffect<unknown>[]): void {
    for (const view of this.views) view.dispatch({ effects })
    if (!this.views.length) this.dispatch({ effects })
  }

  /** What an editor view did; `null`: nobody shows the text as such. */
  took(transactions: readonly Transaction[], from: EditorView | null): void {
    if (from && !this.sides.has(from)) return
    if (from && from === this.views[0]) this.state = from.state
    let changed = false
    for (const transaction of transactions) {
      if (!transaction.docChanged) continue
      changed = true
      for (const view of this.views) {
        if (view === from || transaction.annotation(mirrored)) continue
        // Text can also be dropped into the editor that is not worked in: the steps are in the other one.
        const userEvent = view === this.views[0] ? transaction.annotation(Transaction.userEvent) : undefined
        view.dispatch({ changes: transaction.changes, ...(userEvent && { userEvent }), annotations: [known.of(true), mirrored.of(true)] })
      }
      if (!transaction.annotation(mirrored)) this.movePlaces(transaction)
      if (transaction.annotation(known)) continue
      const changes: TextChange[] = []
      transaction.changes.iterChanges((start, end, _start, _end, inserted) => changes.push([start, end, inserted.toString()]), true)
      this.version++
      void api.files.edit(this.id, this.version, changes)
    }
    if (from && (changed || transactions.some(({ selection }) => selection))) this.moveCursor(from)
    if (!changed) return
    if (!this.info.unsaved && this.version > (this.info.disk?.saved ?? 0)) this.set({ unsaved: true })
    for (const read of this.texts) read()
  }

  /** What is not on screen keeps its place in a text that changes. */
  private movePlaces({ changes }: Transaction): void {
    const shown = new Set(this.sides.values())
    for (const [side, place] of this.places) if (!shown.has(side)) this.places.set(side, { ...place, selection: place.selection.map(changes), scroll: place.scroll?.map(changes) ?? null })
  }

  private moveCursor(view: EditorView): void {
    const side = this.sideOf(view)
    const { selection, doc } = view.state
    const { main } = selection
    const line = doc.lineAt(main.head)
    const next = { line: line.number, column: main.head - line.from + 1, selected: main.to - main.from }
    const before = this.cursorOn(side)
    const isSame = next.line === before.line && next.column === before.column && next.selected === before.selected
    this.places.set(side, { cursor: isSame ? before : next, selection, scroll: null })
    if (!isSame) for (const read of this.cursors) read()
  }
  cursorOn = (side: Side): Cursor => this.places.get(side)?.cursor ?? START

  /** What an editor begins with on a side: where it was there, else where it was or is on the other. */
  startOn(side: Side): { state: EditorState; scrollTo?: StateEffect<unknown> } {
    const first = this.view
    const place = this.places.get(side) ?? (first ? undefined : this.places.get(side === 0 ? 1 : 0))
    const selection = place?.selection ?? this.state!.selection
    const isPlain = !first && selection.eq(this.state!.selection)
    return {
      state: isPlain ? this.state! : this.state!.update({ selection, ...(first && { effects: withoutSteps() }) }).state,
      scrollTo: place ? (place.scroll ?? undefined) : first?.scrollSnapshot()
    }
  }
  addView(view: EditorView, side: Side): void {
    this.views.push(view)
    this.sides.set(view, side)
    if (this.view === view) this.state = view.state
    this.moveCursor(view)
  }
  removeView(view: EditorView): void {
    if (!this.sides.has(view)) return
    const side = this.sideOf(view)
    this.places.set(side, { ...this.places.get(side)!, scroll: view.scrollSnapshot() })
    const isFirst = this.views[0] === view
    this.views.splice(this.views.indexOf(view), 1)
    this.sides.delete(view)
    if (!isFirst) return
    this.state = view.state
    this.views[0]?.dispatch({ effects: stepsOf(view.state) })
  }
  /** The user works in this editor now. */
  lead(view: EditorView): void {
    const [first] = this.views
    const at = this.views.indexOf(view)
    if (!first || at < 1) return
    const steps = stepsOf(first.state)
    this.views.splice(at, 1)
    this.views.unshift(view)
    first.dispatch({ effects: withoutSteps() })
    view.dispatch({ effects: steps })
  }
  /** The editor that is worked in, or was last. */
  get view(): EditorView | null {
    return this.views[0] ?? null
  }
  sideOf = (view: EditorView): Side => this.sides.get(view) ?? 0

  // What the user asks for. Each says itself when it fails.
  save = (): Promise<void> => api.files.save(this.id)
  setEol = (eol: 'lf' | 'crlf'): Promise<void> => api.files.setEol(this.id, eol)
  overwrite = (): Promise<void> => api.files.overwrite(this.id)
  reload = (): Promise<void> => api.files.reload(this.id)
  merge = (): Promise<void> => api.files.merge(this.id)
  compare = () => api.files.compare(this.id)

  /** Counts somebody who shows it; the answer ends that. */
  use(): () => void {
    this.uses++
    this.lastUse = performance.now()
    window.clearTimeout(this.closing)
    // It closed while nobody showed it.
    if (!this.stop) this.begin()
    return () => {
      this.uses--
      this.lastUse = performance.now()
      this.linger()
    }
  }

  private linger(): void {
    if (this.uses > 0) return
    window.clearTimeout(this.closing)
    this.closing = window.setTimeout(() => {
      if (kept.get(this.root)?.has(this.path)) letOldGo()
      else this.close()
    }, LINGER_MS)
  }

  get isIdle(): boolean {
    return this.uses === 0
  }

  close(): void {
    window.clearTimeout(this.closing)
    docs.delete(keyOf(this.root, this.path))
    this.stop?.()
    this.stop = null
  }

  onInfo = (read: () => void): (() => void) => (this.readers.add(read), () => this.readers.delete(read))
  onText = (read: () => void): (() => void) => (this.texts.add(read), () => this.texts.delete(read))
  onCursor = (read: () => void): (() => void) => (this.cursors.add(read), () => this.cursors.delete(read))
}
/** A change another view of the same text made. */
const mirrored = Annotation.define<boolean>()

function letOldGo(): void {
  const idle = [...docs.values()].filter((doc) => doc.isIdle).sort((a, b) => b.lastUse - a.lastUse)
  for (const doc of idle.slice(MOST_KEPT)) doc.close()
}

/** Keeps files open that have a tab, though another tab is on screen. */
export function keepOpen(root: string, paths: ReadonlySet<string>): void {
  kept.set(root, paths)
  for (const doc of docs.values()) if (doc.root === root && doc.isIdle && !paths.has(doc.path)) doc.close()
}

/** The file at a path, opened for as long as the component is there. */
export function useDoc(root: string, path: string): Doc {
  const doc = useMemo(() => docs.get(keyOf(root, path)) ?? new Doc(root, path), [root, path])
  useEffect(() => doc.use(), [doc])
  return doc
}
export const openDoc = (root: string, path: string): Doc | undefined => docs.get(keyOf(root, path))

export const useDocInfo = (doc: Doc): DocInfo => useSyncExternalStore(doc.onInfo, () => doc.info)
export function useCursor(doc: Doc): Cursor {
  const { side } = useContext(OnSide)
  return useSyncExternalStore(doc.onCursor, () => doc.cursorOn(side))
}

/** The text for a view that shows it as something else, at the latest `delay` after a change. */
export function useDocText(doc: Doc, delay = 0): string {
  const [text, setText] = useState(() => doc.text)
  const read = useCallback(() => doc.state && setText(doc.text), [doc])
  useEffect(() => {
    read()
    let timer = 0
    const stop = doc.onText(() => {
      window.clearTimeout(timer)
      if (delay) timer = window.setTimeout(read, delay)
      else read()
    })
    return () => {
      stop()
      window.clearTimeout(timer)
    }
  }, [doc, delay, read])
  return text
}
