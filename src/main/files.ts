import fsp from 'node:fs/promises'
import path from 'node:path'
import { deletePermanently, deleteToTrash } from '../core/files'
import { type Replaced, type ReplaceIn, replaceInFiles, type Replacement } from '../core/search'
import type { Workspace } from '../core/workspace'
import type { Undoable } from '../shared/files'
import { Documents } from './files/documents'
import { FileIndex } from './files/file_index'
import { FolderWatch } from './files/folder_watch'
import { Kernels } from './files/kernels'
import { Roots } from './files/roots'
import type { Messages } from './messages'
import { text } from './text'
import type { Resident, Workspaces } from './workspaces'

/** How long something can be undone: longer than the message that offers it is there. */
const UNDO_MS = 2 * 60_000

interface Undo {
  root: string
  run(): Promise<void>
  forget(): Promise<void>
  timer: NodeJS.Timeout
}

/** The files of the open workspaces as the window works with them. */
export class Files implements Resident {
  readonly watch = new FolderWatch()
  readonly documents: Documents
  readonly index = new FileIndex()
  readonly kernels = new Kernels()
  private readonly undos = new Map<number, Undo>()
  private lastUndo = 0

  constructor(messages: Messages, private readonly workspaces: () => Workspaces) {
    this.documents = new Documents(() => this.roots, this.watch, messages)
  }

  get roots(): Roots {
    return new Roots(this.workspaces())
  }

  async open(ws: Workspace): Promise<void> {
    await this.documents.open(ws)
    // Copies for an undo that an earlier Cosmo did not get to clear away.
    void fsp.rm(deletedFolder(ws), { recursive: true, force: true }).catch(() => {})
  }

  async close(root: string, how: 'stop' | 'leave'): Promise<void> {
    await Promise.all([this.documents.close(root, how), this.kernels.close(root)])
    this.index.drop(root)
    for (const [id, undo] of this.undos) if (undo.root === root) await this.forget(id)
  }

  /** Moves a file or folder to the trash. */
  async remove(root: string, rel: string): Promise<Undoable> {
    const file = this.roots.entry(root, rel)
    const { ws } = this.roots.workspace(root)
    const { restore, forget } = await deleteToTrash(file, deletedFolder(ws))
    return { undo: restore && this.keepUndo(ws.root, restore, forget) }
  }

  /** Deletes for good: the user agreed, for there is no trash. */
  removeForGood = (root: string, rel: string): Promise<void> => deletePermanently(this.roots.entry(root, rel))

  /** Replaces the matches of a search in files. What is open in an editor is saved before, and shows the new text after. */
  async replace(root: string, files: readonly ReplaceIn[], replacement: Replacement): Promise<Pick<Replaced, 'files' | 'matches' | 'failed'> & Undoable> {
    const { ws } = this.roots.workspace(root)
    await this.documents.flush(root)
    const { undo, ...done } = await replaceInFiles(root, files, replacement)
    return { ...done, undo: done.files ? this.keepUndo(ws.root, async () => void (await undo()), async () => {}) : null }
  }

  private keepUndo(root: string, run: () => Promise<void>, forget: () => Promise<void>): number {
    const id = ++this.lastUndo
    const timer = setTimeout(() => void this.forget(id), UNDO_MS)
    timer.unref()
    this.undos.set(id, { root, run, forget, timer })
    return id
  }

  /** Takes back what gave this number. Throws when that is too long ago, or cannot be. */
  async undo(id: number): Promise<void> {
    const undo = this.undos.get(id)
    if (!undo) throw new Error(text('files.no_longer_kept'))
    await undo.run()
    clearTimeout(undo.timer)
    this.undos.delete(id)
  }

  private async forget(id: number): Promise<void> {
    const undo = this.undos.get(id)
    if (!undo) return
    this.undos.delete(id)
    clearTimeout(undo.timer)
    await undo.forget().catch(() => {})
  }
}

const deletedFolder = (ws: Workspace): string => path.join(ws.store.runsDir(), 'deleted')
