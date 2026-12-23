import { type Cell, changeCell, clearOutputs, type JsonObject, type Notebook, parse, serialize } from '../../../../core/notebook/document'
import { forFile, withMessage } from '../../../../core/notebook/output'
import type { KernelEvent } from '../../../../core/notebook/kernel'
import type { FilePlace, KernelState, PythonChoice } from '../../../../shared/files'
import { api, follow, live, RemoteError } from '../../../lib/ipc'
import { t } from '../../../lib/i18n'
import type { Doc } from '../doc'

/** Something the notebook says over its cells. */
export type Notice = { kind: 'trust' } | { kind: 'missing' } | { kind: 'said'; text: string; tone: 'info' | 'err' }

export interface BookState {
  /** Null: the file is no notebook. */
  book: Notebook | null
  kernel: KernelState
  /** Cells that run or wait to, in order; the first one is running. */
  queue: readonly number[]
  pythons: readonly PythonChoice[] | null
  python: string | null
  notice: Notice | null
  installing: boolean
}

/** What a running cell puts out goes into the file this often: a loop that prints would write it all the time. */
const WRITE_MS = 1000

const books = new WeakMap<Doc, Book>()
export const bookOf = (doc: Doc): Book => {
  const known = books.get(doc)
  if (known) return known
  const made = new Book(doc)
  books.set(doc, made)
  return made
}

/**
 * A notebook that is open. It goes on while another tab is on screen: cells run, and what they put out goes into the file. The kernel
 * starts with the first cell that is run and ends with the tab.
 */
export class Book {
  state: BookState
  private readonly readers = new Set<() => void>()
  private written: string
  private timer = 0
  private frame = 0
  private stop: (() => void) | null = null
  private release: (() => void) | null = null
  /** The user said once that this notebook may run code. */
  private trusted = false
  private asked: readonly number[] = []
  /** The next output takes the place of all before it. */
  private clears = false

  constructor(private readonly doc: Doc) {
    this.written = doc.text
    this.state = { book: read(this.written), kernel: 'off', queue: [], pythons: null, python: null, notice: null, installing: false }
    doc.onText(() => this.reread())
  }

  private get place(): FilePlace {
    return { root: this.doc.root, path: this.doc.path }
  }

  private set(change: Partial<BookState>): void {
    this.state = { ...this.state, ...change }
    for (const reader of this.readers) reader()
  }
  onChange = (reader: () => void): (() => void) => (this.readers.add(reader), () => this.readers.delete(reader))

  /** Somebody else changed the text: the disk, an undo, the source view. Cells that are the same stay the same ones. */
  private reread(): void {
    if (!this.doc.state || this.doc.text === this.written) return
    this.written = this.doc.text
    const next = read(this.written)
    const before = this.state.book
    const book = next && before ? { ...next, cells: next.cells.map((cell, i) => (before.cells[i]?.kind === cell.kind && before.cells[i].source === cell.source ? { ...cell, key: before.cells[i].key } : cell)) } : next
    const keys = new Set(book?.cells.map(({ key }) => key))
    this.set({ book, queue: this.state.queue.filter((key, i) => i === 0 || keys.has(key)) })
  }

  /** Changes the notebook as it is now (a running cell changes it too), and its file with it; `later`: soon after. */
  edit(change: (book: Notebook) => Notebook, later = false): void {
    if (!this.state.book) return
    this.set({ book: change(this.state.book) })
    if (!later) return this.write()
    this.timer ||= window.setTimeout(() => this.write(), WRITE_MS)
  }
  private write(): void {
    window.clearTimeout(this.timer)
    this.timer = 0
    const { book } = this.state
    if (!book || !this.doc.state) return
    this.written = serialize({ ...book, cells: book.cells.map((cell) => (cell.outputs.some(isLive) ? { ...cell, outputs: forFile(cell.outputs) } : cell)) })
    this.doc.replace(this.written, 'input.notebook')
  }

  async loadPythons(): Promise<void> {
    if (this.state.pythons) return
    const pythons = await api.notebooks.pythons(this.place)
    this.set({ pythons, python: this.state.python ?? pythons[0]?.label ?? null })
  }
  async choosePython(label: string): Promise<void> {
    if (label === this.state.python) return
    this.set({ python: label, notice: null })
    if (this.state.kernel !== 'off') await this.restart()
  }

  private follow(): void {
    if (this.stop) return
    // While its kernel runs, the file stays open.
    this.release = this.doc.use()
    this.stop = follow(live.notebooks.kernel, this.place, (update) => {
      if ('error' in update) this.fail(new RemoteError(update.error).message)
      else if ('set' in update) this.set({ kernel: update.set })
      else if ('state' in update.patch) this.set({ kernel: update.patch.state })
      else this.heard(update.patch.event)
    })
  }

  /** Runs cells one after another. The first time the user is asked: it is code from a file. */
  run(keys: readonly number[]): void {
    const wanted = keys.filter((key) => !this.state.queue.includes(key) && this.cell(key)?.kind === 'code')
    if (!wanted.length) return
    if (!this.trusted) {
      this.asked = wanted
      return this.set({ notice: { kind: 'trust' } })
    }
    const isIdle = this.state.queue.length === 0
    this.set({ queue: [...this.state.queue, ...wanted], notice: null })
    if (isIdle) this.next()
  }
  trust(): void {
    this.trusted = true
    this.set({ notice: null })
    this.run(this.asked)
  }
  dismiss(): void {
    this.set({ notice: null })
  }

  private cell(key: number): Cell | undefined {
    return this.state.book?.cells.find((cell) => cell.key === key)
  }
  private next(): void {
    const [key] = this.state.queue
    const cell = key === undefined ? undefined : this.cell(key)
    if (key === undefined) return
    if (!cell) {
      this.set({ queue: this.state.queue.slice(1) })
      return this.next()
    }
    this.follow()
    this.clears = false
    this.edit((book) => changeCell(book, key, { outputs: [], execution_count: null }), true)
    api.notebooks.run(this.place, cell.source, this.state.python).catch((error: RemoteError) => this.fail(error.kind === 'no_python' ? t('nb.no_python') : t('nb.start_failed', { error: error.message })))
  }
  private fail(text: string): void {
    this.set({ queue: [], notice: { kind: 'said', text, tone: 'err' } })
    this.end()
  }

  private heard(event: KernelEvent): void {
    const [key] = this.state.queue
    const cell = key === undefined ? undefined : this.cell(key)
    if (event.kind === 'output' && cell) {
      if (event.message === 'clear_output' && event.content.wait) {
        this.clears = true
        return
      }
      const outputs = withMessage(this.clears ? [] : cell.outputs, event.message, event.content)
      this.clears = false
      this.state = { ...this.state, book: changeCell(this.state.book!, cell.key, { outputs }) }
      // Many lines come in one frame; they are drawn once.
      this.frame ||= requestAnimationFrame(() => {
        this.frame = 0
        this.edit((book) => book, true)
      })
    } else if (event.kind === 'done') {
      const isWrong = event.status !== 'ok'
      if (cell) this.edit((book) => changeCell(book, cell.key, { execution_count: event.execution_count }))
      this.set({ queue: isWrong ? [] : this.state.queue.slice(1) })
      if (!isWrong) this.next()
    } else if (event.kind === 'missing') {
      this.set({ queue: [], notice: { kind: 'missing' } })
      this.end()
    } else if (event.kind === 'exit') {
      this.write()
      this.set({ queue: [], kernel: 'off', notice: { kind: 'said', tone: 'err', text: event.said ? t('nb.kernel_died', { detail: event.said.split('\n').slice(-6).join('\n') }) : `${t('nb.kernel_died', { detail: '' }).trim()} ${t('nb.kernel_died_plain')}` } })
      this.end()
    }
  }

  interrupt(): void {
    this.set({ queue: this.state.queue.slice(0, 1) })
    void api.notebooks.interrupt(this.place).catch(() => {})
  }
  async restart(): Promise<void> {
    this.set({ queue: [], notice: null })
    if (this.stop) await api.notebooks.stop(this.place).catch(() => {})
  }
  async install(): Promise<void> {
    this.follow()
    this.set({ installing: true })
    try {
      await api.notebooks.install(this.place, this.state.python)
      this.set({ installing: false, notice: { kind: 'said', tone: 'info', text: t('nb.installed') } })
    } catch (error) {
      this.set({ installing: false, notice: { kind: 'said', tone: 'err', text: t('nb.install_failed', { error: (error as Error).message }) } })
    }
  }
  clear(): void {
    this.edit(clearOutputs)
  }

  /** Nothing runs any more: the kernel is let go. */
  end(): void {
    this.stop?.()
    this.stop = null
    this.release?.()
    this.release = null
    this.set({ kernel: 'off' })
  }
}

const isLive = (output: JsonObject): boolean => 'transient' in output

function read(text: string): Notebook | null {
  try {
    return parse(text.trim() ? text : '{"cells": [], "metadata": {}, "nbformat": 4, "nbformat_minor": 5}')
  } catch {
    return null
  }
}
