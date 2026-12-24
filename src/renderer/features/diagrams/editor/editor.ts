import { create, type StoreApi, type UseBoundStore } from 'zustand'
import type { ArrangeMode } from '../../../../core/diagrams/layout'
import { Diagram } from '../../../../core/diagrams/model'
import { changedIds, mergeDiagrams, same } from '../../../../shared/diagram_merge'
import type { DiagramFile, DiagramRef } from '../../../../shared/diagrams'
import { t } from '../../../lib/i18n'
import { api, follow, live } from '../../../lib/ipc'
import { toast } from '../../../kit/toasts'
import { engine } from '../engine/client'
import type { View } from '../model/view'

export type Tool = 'select' | 'hand' | 'connect' | 'note'

export interface EditorState {
  /** Its file. */
  key: string
  /** What is on the canvas; null until the file has been read. */
  doc: Diagram | null
  status: 'loading' | 'ready' | 'gone' | 'broken'
  /** Why the file cannot be read, or the last change could not be saved. */
  error: string | null
  tool: Tool
  nodes: readonly string[]
  edges: readonly string[]
  /** The box or line whose label is being written. */
  editing: string | null
  canUndo: boolean
  canRedo: boolean
  /** Places were given to boxes only to show them; the file does not have them yet. */
  arranged: ArrangeMode
  /** Somebody else changed the file: what it was before, for Undo, and what is new. */
  news: { before: Diagram; after: Diagram; ids: readonly string[] } | null
}

interface Step {
  before: Diagram
  after: Diagram
  /** Changes with the same key soon after each other are one step (typing in one field). */
  key: string | null
  at: number
}

const MOST_STEPS = 200
const ONE_STEP_MS = 1500
const SAVE_AFTER_MS = 350
/** How often a save is put on a file that keeps changing under it. */
const TRIES = 5

const START: Omit<EditorState, 'key'> = { doc: null, status: 'loading', error: null, tool: 'select', nodes: [], edges: [], editing: null, canUndo: false, canRedo: false, arranged: 'none', news: null }

/** One open diagram: what the user does to it, and what comes from the file, without either losing the other. */
export class Editor {
  readonly use: UseBoundStore<StoreApi<EditorState>>
  /** Where the canvas was left. */
  view: View | null = null
  /** The user moved or zoomed the view, or changed something: from now on it never moves by itself. */
  touched = false

  /** The file as it was last read or written, with the places it is shown with. */
  private base: Diagram | null = null
  private original: Diagram | null = null
  private version: string | null = null
  private past: Step[] = []
  private future: Step[] = []
  private timer: number | null = null
  private saving: Promise<void> | null = null
  /** What came from the file while it could not be taken in. */
  private waiting: { file: DiagramFile | null } | null = null
  private holds = 0
  private stop: (() => void) | null = null
  private users = 0

  constructor(public ref: DiagramRef) {
    this.use = create<EditorState>(() => ({ ...START, key: ref.key }))
  }

  get state(): EditorState {
    return this.use.getState()
  }
  private set(state: Partial<EditorState>): void {
    this.use.setState(state)
  }

  /** Follows the file while somebody looks at the diagram. */
  open(): () => void {
    this.users++
    this.stop ??= this.watch()
    return () => {
      if (--this.users) return
      this.stop?.()
      this.stop = null
      void this.flush()
      this.set({ editing: null, tool: 'select' })
    }
  }

  private watch(): () => void {
    return follow(live.diagrams.file, this.ref, (update) => {
      if ('error' in update) this.set({ status: 'broken', error: update.error.message })
      else if ('set' in update) void this.arrived(update.set)
    })
  }

  /** A file with the extension of an older version is saved under today's. */
  private moved(key: string): void {
    editors.delete(idOf(this.ref))
    this.ref = { ...this.ref, key }
    editors.set(idOf(this.ref), this)
    if (!this.stop) return
    this.stop()
    this.stop = this.watch()
    this.set({ key })
  }

  /** The file changed on disk, or was read for the first time. */
  private async arrived(file: DiagramFile | null): Promise<void> {
    if (this.saving || this.holds) return void (this.waiting = { file })
    if (!file) return this.set({ status: 'gone', editing: null })
    if (file.version === this.version) return void (this.state.status !== 'ready' && this.set({ status: 'ready', error: null }))
    const { doc } = this.state
    if (!doc || !this.base) {
      const [placed, arranged] = await engine.ask('view', file.diagram)
      if (this.base) return this.arrived(file)
      this.base = placed
      this.original = file.diagram
      this.version = file.version
      this.set({ doc: placed, status: 'ready', error: null, arranged })
      return this.unseen()
    }
    const theirs = await this.placed(file.diagram)
    // The user went on while the places were worked out: take it in when they are done.
    if (this.saving || this.holds) return void (this.waiting = { file })
    this.take(theirs, file.version)
  }

  /** What agents did to it while nobody looked is shown as if it came now. */
  private async unseen(): Promise<void> {
    const old = await api.diagrams.before(this.ref).catch(() => null)
    if (!old) return
    const before = await this.placed(old)
    const { doc, news } = this.state
    if (!doc || news) return
    if (same(before, doc)) return this.seen()
    this.set({ news: { before, after: doc, ids: changedIds(before, doc) } })
  }

  private seen(): void {
    void api.diagrams.seen(this.ref).catch(() => {})
  }

  /** What came from outside, with the places its boxes have here where it names none. */
  private async placed(theirs: Diagram): Promise<Diagram> {
    const mine = new Map(this.state.doc!.nodes.map((n) => [n.id, n]))
    const nodes = theirs.nodes.map((n) => {
      const here = mine.get(n.id)
      if (n.position || !here?.position) return n
      return { ...n, position: here.position, data: { ...n.data, size: n.data.size ?? here.data.size } }
    })
    return nodes.every((n) => n.position) ? { ...theirs, nodes } : engine.ask('place', { ...theirs, nodes })
  }

  private take(theirs: Diagram, version: string): void {
    const before = this.state.doc!
    const after = mergeDiagrams(this.base!, before, theirs)
    this.base = theirs
    this.original = theirs
    this.version = version
    const isNews = !same(before, after)
    this.set({
      doc: isNews ? after : before, status: 'ready', error: null, ...this.kept(after),
      ...(isNews && { arranged: 'none' as const, news: { before: this.state.news?.before ?? before, after, ids: changedIds(before, after) } })
    })
    if (!same(after, theirs)) this.saveSoon()
  }

  /** The selection without what is gone. */
  private kept(doc: Diagram): Pick<EditorState, 'nodes' | 'edges' | 'editing'> {
    const ids = Diagram.takenIds(doc)
    const { nodes, edges, editing } = this.state
    return { nodes: nodes.filter((id) => ids.has(id)), edges: edges.filter((id) => ids.has(id)), editing: editing && ids.has(editing) ? editing : null }
  }

  /** While the hand holds something, nothing from outside may change it. Returns what lets go. */
  hold(): () => void {
    this.holds++
    let held = true
    return () => {
      if (!held) return
      held = false
      this.holds--
      this.takeWaiting()
    }
  }

  private takeWaiting(): void {
    const { waiting } = this
    if (!waiting || this.saving || this.holds) return
    this.waiting = null
    void this.arrived(waiting.file)
  }

  /** Changes the diagram: `edit` works on a copy. Returns what `edit` returns. */
  change<T>(edit: (doc: Diagram) => T, key: string | null = null): T | undefined {
    const before = this.state.doc
    if (!before || this.state.status === 'broken') return undefined
    const after = structuredClone(before)
    const result = edit(after)
    if (same(before, after)) return result
    this.put(before, after, key)
    return result
  }

  private put(before: Diagram, after: Diagram, key: string | null): void {
    const now = performance.now()
    const last = this.past.at(-1)
    if (key && last?.key === key && now - last.at < ONE_STEP_MS && last.after === before) Object.assign(last, { after, at: now })
    else this.past = [...this.past, { before, after, key, at: now }].slice(-MOST_STEPS)
    this.future = []
    this.touched = true
    this.show(after)
  }

  private show(doc: Diagram): void {
    this.set({ doc, ...this.kept(doc), canUndo: this.past.length > 0, canRedo: this.future.length > 0, arranged: 'none' })
    this.saveSoon()
  }

  undo(): void {
    const step = this.past.pop()
    if (!step) return
    const now = this.state.doc!
    const doc = mergeDiagrams(step.after, now, step.before)
    this.future.push({ ...step, before: doc, after: now })
    this.show(doc)
    this.selectChanged(now, doc)
  }

  redo(): void {
    const step = this.future.pop()
    if (!step) return
    const now = this.state.doc!
    const doc = mergeDiagrams(step.before, now, step.after)
    this.past.push({ ...step, before: now, after: doc, key: null })
    this.show(doc)
    this.selectChanged(now, doc)
  }

  /** Shows what a step changed. */
  private selectChanged(before: Diagram, after: Diagram): void {
    const ids = new Set(changedIds(before, after))
    if (ids.size && ids.size < 50) this.select(after.nodes.filter((n) => ids.has(n.id)).map((n) => n.id), after.edges.filter((e) => ids.has(e.id)).map((e) => e.id))
  }

  /** Takes back what came from outside, and only that. */
  undoNews(): void {
    const { news, doc } = this.state
    if (!news || !doc) return
    this.dropNews()
    this.put(doc, mergeDiagrams(news.after, doc, news.before), null)
  }
  dropNews(): void {
    this.set({ news: null })
    this.seen()
  }

  select(nodes: readonly string[], edges: readonly string[] = []): void {
    this.touched = true
    this.set({ nodes, edges, editing: null })
  }
  setTool(tool: Tool): void {
    this.set({ tool, editing: null })
  }
  edit(id: string | null): void {
    this.set({ editing: id })
  }

  /** Lays everything out anew. */
  async arrange(): Promise<void> {
    const before = this.state.doc
    if (!before) return
    const after = await engine.ask('arrange', before)
    const now = this.state.doc!
    this.put(now, mergeDiagrams(before, now, after), null)
  }

  /** Shows the places of the file instead of those that were found for it. */
  async showOriginal(): Promise<void> {
    if (!this.original) return
    const doc = await engine.ask('place', this.original)
    this.base = doc
    this.set({ doc, arranged: 'none' })
  }

  /** Writes the places that were found into the file. */
  keepArranged(): void {
    this.set({ arranged: 'none' })
    this.touched = true
    void this.save()
  }

  private saveSoon(): void {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.save(), SAVE_AFTER_MS)
  }

  /** Saves now what is not saved. */
  async flush(): Promise<void> {
    if (this.timer !== null) await this.save()
    else await this.saving
  }

  /** The last time failed: tries once more. */
  saveAgain(): void {
    void this.save()
  }

  private async save(): Promise<void> {
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
    if (this.saving) {
      await this.saving
      // Changed again while it was being written.
      return this.state.doc === this.base ? undefined : this.save()
    }
    this.saving = this.write().finally(() => (this.saving = null))
    await this.saving
    this.takeWaiting()
  }

  private async write(): Promise<void> {
    for (let tries = 0; tries < TRIES; tries++) {
      const { doc, status } = this.state
      if (!doc || status !== 'ready') return
      // What came from outside had it all.
      if (tries > 0 && same(doc, this.base)) return
      try {
        const result = await api.diagrams.save(this.ref, doc, this.version)
        if ('key' in result) {
          this.base = doc
          this.original = doc
          this.version = result.version
          if (result.key !== this.ref.key) this.moved(result.key)
          if (this.state.error) this.set({ error: null })
          return
        }
        if (!result.changed) return this.set({ status: 'gone', editing: null })
        this.take(await this.placed(result.changed.diagram), result.changed.version)
        if (this.timer !== null) window.clearTimeout(this.timer)
        this.timer = null
      } catch (error) {
        this.set({ error: (error as Error).message })
        // On another page nobody would see it.
        if (!this.users) toast({ title: t('diagrams.not_saved'), detail: (error as Error).message, tone: 'err', id: `diagram ${this.ref.key}`, actions: [{ label: t('diagrams.try_again'), run: () => this.saveAgain() }] })
        return
      }
    }
    this.saveSoon()
  }

  /** The file is gone or cannot be read, and the user wants what is on the canvas in it. */
  async putBack(): Promise<void> {
    const { doc } = this.state
    if (!doc) return
    this.version = await api.diagrams.replace(this.ref, doc)
    this.base = doc
    this.original = doc
    this.set({ status: 'ready', error: null })
  }
}

/** Diagrams left open keep what can be undone and where the view was. */
const MOST_KEPT = 12
const editors = new Map<string, Editor>()
const idOf = ({ root, key }: DiagramRef): string => `${root}\n${key}`

export function editorOf(ref: DiagramRef): Editor {
  const id = idOf(ref)
  const editor = editors.get(id) ?? new Editor(ref)
  editors.delete(id)
  editors.set(id, editor)
  if (editors.size > MOST_KEPT) editors.delete(editors.keys().next().value!)
  return editor
}

/** Everything that is being written is on disk (the window closes). */
export const flushEditors = (): Promise<unknown> => Promise.all([...editors.values()].map((editor) => editor.flush()))
window.addEventListener('pagehide', () => void flushEditors())
