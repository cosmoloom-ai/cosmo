import fsp from 'node:fs/promises'
import path from 'node:path'
import { TextDocument } from '../../core/files'
import { realPath } from '../../core/files/real_path'
import { isBinary } from '../../core/git/changes'
import { logWarn } from '../../core/store'
import { Emitter } from '../../core/util/emitter'
import { reason } from '../../core/util/paths'
import { coalesce } from '../../core/util/timing'
import type { Workspace } from '../../core/workspace'
import type { DocumentPatch, FilePlace, Opened } from '../../shared/files'
import type { LiveUpdate } from '../../shared/ipc'
import type { Messages } from '../messages'
import { text, why } from '../text'
import type { Resident } from '../workspaces'
import { Drafts } from './drafts'
import type { FolderWatch } from './folder_watch'
import { OpenDocument } from './open_document'
import type { Roots } from './roots'

/** So much of a file that is too large to edit is shown. */
const HEAD_BYTES = 2 << 20
/** A burst of events about one file is one look at it. */
const SETTLE_MS = 60

interface Events {
  saved: FilePlace
}

type Send = (update: LiveUpdate<Opened, DocumentPatch>) => void

interface Held {
  document: OpenDocument
  /** The root of the workspace it belongs to. */
  workspace: string
  recovered: string
  drafts: Drafts
  stop(): void
}

/** The text files that are open in the window's editors. Each is saved when its editor goes, its workspace closes or Cosmo ends. */
export class Documents extends Emitter<Events> implements Resident {
  private readonly held = new Map<number, Held>()
  /** Files whose editor is gone and that are being saved, with the workspace of each. */
  private readonly leaving = new Map<Promise<void>, string>()
  /** Workspaces that go because Cosmo ends: there is no window to tell anything. */
  private readonly ending = new Set<string>()
  private ids = 0

  constructor(
    private readonly roots: () => Roots,
    private readonly watch: FolderWatch,
    private readonly messages: Messages
  ) {
    super()
  }

  open(ws: Workspace): Promise<void> {
    this.ending.delete(ws.root)
    for (const file of new Drafts(ws.store).takeCopies()) this.messages.tell({ title: text('code.recovered', { path: file }), tone: 'info' })
    return Promise.resolve()
  }

  /** Nothing of the user's is lost with the workspace, nor what a window that went just before was still saving. */
  async close(root: string, how: 'stop' | 'leave'): Promise<void> {
    if (how === 'leave') this.ending.add(root)
    for (const [id, { workspace }] of this.held) if (workspace === root) this.leave(id)
    await Promise.all([...this.leaving].filter(([, workspace]) => workspace === root).map(([saved]) => saved))
  }

  /** Opens a file for one editor; it is open until what comes back is called. */
  follow({ root, path: rel }: FilePlace, send: Send): () => void {
    let id: number | null = null
    let isOver = false
    const start = async (): Promise<void> => {
      const { ws } = this.roots().workspace(root)
      const file = this.roots().content(root, rel)
      const doc = await TextDocument.open(file)
      if (isOver) return
      if (!doc) return send({ set: await withoutText(file) })
      id = ++this.ids
      const at = { root, path: rel }
      const drafts = new Drafts(ws.store)
      const document = new OpenDocument(id, at, doc, drafts, (patch) => send({ patch }), () => this.emit('saved', { ...at }))
      const look = coalesce(() => void document.check().catch((e: unknown) => logWarn(`${at.path}: ${reason(e)}`)), SETTLE_MS, 500)
      const seen = (name: string | null): void => {
        if (name === null || name === path.basename(at.path) || name === path.basename(real)) look()
      }
      // Behind a link, the file that changes is the one it leads to.
      const real = realPath(file)
      const stops = [
        ...[...new Set([path.dirname(file), path.dirname(real)])].map((dir) => this.watch.on(dir, seen)),
        // Git may have made the folder anew.
        ws.events.on('change', ({ domain, ids }) => {
          if (domain === 'git' && (ids.length === 0 || ids.includes(path.relative(ws.root, path.join(root, at.path)).replaceAll('\\', '/')))) look()
        }),
        look.cancel
      ]
      this.held.set(id, { document, workspace: ws.root, recovered: path.join(ws.store.runsDir(), 'recovered'), drafts, stop: () => stops.forEach((stop) => stop()) })
      send({ set: { kind: 'text', id, text: document.text, eol: document.state().eol, read_only: document.readOnly, state: document.state() } })
    }
    start().catch((e: unknown) => send({ error: { message: why(e), kind: (e as { kind?: string }).kind ?? null, data: null } }))
    return () => {
      isOver = true
      if (id !== null) this.leave(id)
    }
  }

  private leave(id: number): void {
    const held = this.held.get(id)
    if (!held) return
    this.held.delete(id)
    held.stop()
    const saved: Promise<void> = this.save(held).finally(() => this.leaving.delete(saved))
    this.leaving.set(saved, held.workspace)
  }

  private async save({ document, workspace, recovered, drafts }: Held): Promise<void> {
    const { path: rel } = document.at
    try {
      const kept = await document.close(recovered)
      if (this.ending.has(workspace)) {
        if (kept?.kept === 'copy') drafts.noteCopy(kept.file)
      } else if (kept?.kept === 'draft') this.messages.tell({ title: text('code.kept', { name: path.basename(rel) }), tone: 'info' })
      else if (kept) this.messages.tell({ title: text('code.recovered', { path: kept.file }), tone: 'info' })
    } catch (e) {
      logWarn(`leaving ${rel}: ${reason(e)}`)
      this.messages.tell({ title: text('code.save_failed', { name: path.basename(rel) }), detail: why(e), tone: 'err' })
    }
  }

  /** An open file. Throws when its editor is gone. */
  get(id: number): OpenDocument {
    const held = this.held.get(id)
    if (!held) throw new Error(text('code.not_open'))
    return held.document
  }

  /** Writes what is not saved yet, before something else changes the files. */
  async flush(root: string): Promise<void> {
    await Promise.all([...this.held.values()].filter(({ document }) => document.at.root === root).map(({ document }) => document.flush()))
  }

  /** Moves a file or folder while its files are open: their editors go on with them. */
  async move(root: string, from: string, move: () => string): Promise<string> {
    let to = from
    const open = [...this.held.values()].map(({ document }) => document).filter(({ at }) => at.root === root && (at.path === from || at.path.startsWith(`${from}/`)))
    const steps = open.reduce<() => Promise<void>>((next, document) => {
      const rest = document.at.path.slice(from.length)
      return () => document.moved(() => to + rest, next)
    }, async () => void (to = move()))
    await steps()
    return to
  }
}

/** Why a file has no text to edit. */
async function withoutText(file: string): Promise<Opened> {
  const stat = await fsp.stat(file).catch(() => null)
  if (!stat) return { kind: 'missing' }
  if (stat.isDirectory()) return { kind: 'folder' }
  const handle = await fsp.open(file, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(Math.min(HEAD_BYTES, stat.size)), 0, Math.min(HEAD_BYTES, stat.size), 0)
    const head = buffer.subarray(0, bytesRead)
    if (isBinary(head)) return { kind: 'binary', size: stat.size }
    // Not half a line.
    const end = head.lastIndexOf(10)
    return { kind: 'large', size: stat.size, head: head.toString('utf8', 0, end > 0 ? end : bytesRead).replaceAll('\r\n', '\n') }
  } finally {
    await handle.close()
  }
}
