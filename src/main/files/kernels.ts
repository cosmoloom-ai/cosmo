import path from 'node:path'
import { installKernel, interpreters, Kernel, type KernelEvent, type Python } from '../../core/notebook'
import type { FilePlace, KernelState, PythonChoice } from '../../shared/files'
import type { LiveUpdate } from '../../shared/ipc'
import { reason } from '../../core/util/paths'

/** A notebook that is open: its kernel runs from the first cell that is run until the notebook is closed. */
interface Book {
  workspace: string
  root: string
  file: string
  kernel: Kernel | null
  state: KernelState
  /** Cells given to the kernel that are not done. */
  waiting: number
  send(update: LiveUpdate<KernelState, KernelPatch>): void
}

export type KernelPatch = { state: KernelState } | { event: KernelEvent }

/** The kernels of the open notebooks. One is only started when the user runs a cell. */
export class Kernels {
  private readonly books = new Map<string, Book>()

  /** Follows the kernel of a notebook; when nobody does any more it ends. */
  follow(workspace: string, { root, path: rel }: FilePlace, file: string, send: Book['send']): () => void {
    const key = keyOf(root, rel)
    const book: Book = { workspace, root, file, kernel: null, state: 'off', waiting: 0, send }
    // Another view of the same notebook takes over; its cells are in one of them only.
    void this.end(key)
    this.books.set(key, book)
    send({ set: 'off' })
    return () => {
      if (this.books.get(key) === book) void this.end(key)
    }
  }

  /** The interpreters for a notebook, the most likely first. */
  choices = (root: string, file: string): PythonChoice[] => interpreters(file, root).map(({ label, program }) => ({ label, program }))

  private python(book: Book, label: string | null): Python {
    const found = interpreters(book.file, book.root)
    const python = found.find((p) => p.label === label) ?? found[0]
    if (!python) throw Object.assign(new Error('no Python'), { kind: 'no_python' })
    return python
  }

  /** Runs code after what is already waiting, in a kernel that is started when there is none. */
  run(place: FilePlace, code: string, python: string | null): void {
    const book = this.get(place)
    book.kernel ??= this.start(book, this.python(book, python))
    book.waiting++
    book.kernel.run(code)
    if (book.state === 'idle') this.set(book, 'busy')
  }

  interrupt(place: FilePlace): void {
    this.get(place).kernel?.interrupt()
  }

  /** Ends the kernel; the next cell starts a new one. */
  async stop(place: FilePlace): Promise<void> {
    const book = this.get(place)
    const { kernel } = book
    book.kernel = null
    book.waiting = 0
    this.set(book, 'off')
    await kernel?.close()
  }

  install(place: FilePlace, python: string | null): Promise<void> {
    const book = this.get(place)
    return installKernel(this.python(book, python), path.dirname(book.file))
  }

  private get({ root, path: rel }: FilePlace): Book {
    const book = this.books.get(keyOf(root, rel))
    if (!book) throw new Error(`${rel} is not open`)
    return book
  }

  private start(book: Book, python: Python): Kernel {
    this.set(book, 'starting')
    const kernel: Kernel = Kernel.start(python, path.dirname(book.file), (event) => {
      // One that was stopped has nothing more to say.
      if (book.kernel !== kernel) return
      if (event.kind === 'ready') this.set(book, book.waiting ? 'busy' : 'idle')
      if (event.kind === 'done') {
        book.waiting = Math.max(0, book.waiting - 1)
        if (!book.waiting) this.set(book, 'idle')
      }
      if (event.kind === 'exit' || event.kind === 'missing') {
        book.kernel = null
        book.waiting = 0
        this.set(book, 'off')
      }
      book.send({ patch: { event } })
    })
    return kernel
  }

  private set(book: Book, state: KernelState): void {
    if (book.state === state) return
    book.state = state
    book.send({ patch: { state } })
  }

  private async end(key: string): Promise<void> {
    const book = this.books.get(key)
    this.books.delete(key)
    const kernel = book?.kernel
    if (book) book.kernel = null
    await kernel?.close()
  }

  /** Ends the kernels of a workspace. */
  async close(root: string): Promise<void> {
    await Promise.all([...this.books].filter(([, book]) => book.workspace === root).map(([key]) => this.end(key).catch((e: unknown) => reason(e))))
  }
}

const keyOf = (root: string, rel: string): string => `${root}\0${rel}`
