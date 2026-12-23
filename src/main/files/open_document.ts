import path from 'node:path'
import * as editor_settings from '../../core/editor_settings'
import { defaultEol, type Eol, merge, TextDocument, textForSave } from '../../core/files'
import { hasMarkers } from '../../core/merge_conflicts/text'
import { logWarn } from '../../core/store'
import { reason } from '../../core/util/paths'
import { coalesce } from '../../core/util/timing'
import type { DocumentPatch, DocumentState, Offer, TextChange } from '../../shared/files'
import { text as word, why } from '../text'
import type { Drafts } from './drafts'

/** A text is saved this long after the last edit… */
const QUIET_MS = 1000
/** …and at the latest this long after the first one that is not saved. */
const LONGEST_MS = 5000
/** Edits that cannot be saved are put aside this often. */
const DRAFT_MS = 1000

type Held = DocumentState['held']

interface Waiting extends Offer {
  /** What the disk held when the text was made; null when it does not matter. */
  disk: string | null
  answered: (taken: boolean) => void
}

/** Where the window puts the edits it sends: at once, so nothing is lost when it goes. */
export interface OpenedAt {
  root: string
  path: string
}

/**
 * A text file open in an editor of the window. The window sends each edit; this end saves them, and watches what others do to the file.
 * Whenever the window should show another text it is offered one (`Offer`): the window alone knows whether the user typed on.
 */
export class OpenDocument {
  /** The text at `version` without the edits in `pending`: they are only put in when the text is needed. */
  private held_text: string
  private version = 0
  private pending: TextChange[][] = []
  private saved = 0
  private held: Held = null
  private revision = 0
  private problem: string | null = null
  private eol: Eol
  /** The file's line ends were changed: it is written although its text is the same. */
  private isRewritten = false
  private offered: Waiting | null = null
  private offers = 0
  private turn: Promise<unknown> = Promise.resolve()
  private isClosed = false
  private readonly autosave = coalesce(() => this.later(() => this.write()), QUIET_MS, LONGEST_MS)
  private readonly putAside = coalesce(() => this.keepDraft(), DRAFT_MS, DRAFT_MS)

  constructor(
    readonly id: number,
    readonly at: OpenedAt,
    private doc: TextDocument,
    private readonly drafts: Drafts,
    private readonly send: (patch: DocumentPatch) => void,
    private readonly wasSaved: () => void
  ) {
    this.held_text = doc.text
    this.eol = doc.eol ?? defaultEol(editor_settings.get().eol, at.path)
    const draft = drafts.read(at.root, at.path)
    if (!draft || doc.read_only) return
    if (draft.text === doc.text) {
      drafts.drop(at.root, at.path)
      return
    }
    // Where the user left it: their text, made from what the file held then.
    this.held_text = draft.text
    this.saved = -1
    if (hasMarkers(draft.text) && !hasMarkers(draft.base)) this.held = 'merging'
    doc.reload(draft.base)
    this.check().catch((e: unknown) => logWarn(`${at.path}: ${reason(e)}`))
    this.autosave()
  }

  get text(): string {
    if (this.pending.length) {
      for (const changes of this.pending) this.held_text = apply(this.held_text, changes)
      this.pending = []
    }
    return this.held_text
  }

  get readOnly(): boolean {
    return this.doc.read_only
  }

  state(): DocumentState {
    return { saved: this.saved, held: this.held, revision: this.revision, problem: this.problem, eol: this.eol === '\n' ? 'lf' : 'crlf' }
  }

  private get isDirty(): boolean {
    return this.version !== this.saved || this.isRewritten
  }

  edit(version: number, changes: TextChange[]): void {
    this.pending.push(changes)
    this.edited(version)
  }

  /** The whole text, from a view that does not edit it as text. */
  set(version: number, text: string): void {
    this.pending = []
    this.held_text = text
    this.edited(version)
  }

  private edited(version: number): void {
    this.version = version
    if (this.held === 'changed' || this.held === 'gone') return this.putAside()
    if (this.held === 'failed') this.putAside()
    this.autosave()
  }

  setEol(eol: 'lf' | 'crlf'): void {
    const wanted = eol === 'lf' ? '\n' : '\r\n'
    if (wanted === this.eol) return
    this.eol = wanted
    this.isRewritten = true
    this.tell()
    this.autosave()
  }

  /** The user saves: with the formatter, if that is wanted. Resolves when the text is on the disk, or cannot be. */
  save(): Promise<void> {
    return this.inTurn(async () => {
      if (this.doc.read_only) return
      // Said once more: the user asks for it.
      if (this.held === 'changed' || this.held === 'gone') return this.hold(this.held)
      const settings = editor_settings.get()
      const formatter = settings.format_on_save ? editor_settings.EditorSettings.formatter(settings, this.at.root) : null
      let failed: unknown = null
      let next = this.text
      try {
        if (formatter) next = (await editor_settings.format(formatter, this.at.root, this.at.path, next))?.replaceAll('\r\n', '\n') ?? next
      } catch (e) {
        failed = e
      }
      next = textForSave(next, '\n', settings.insert_final_newline)
      if (next !== this.text) await this.offer('formatted', next, null)
      await this.write(true)
      if (failed) throw new Error(word('code.format_failed', { error: why(failed) }))
    })
  }

  /** Writes over what the disk holds: the user chose to. */
  overwrite(): Promise<void> {
    return this.inTurn(async () => {
      const version = this.version
      const text = this.text
      await this.doc.save(textForSave(text, this.eol, false), true)
      this.isSaved(version)
    })
  }

  /** Takes what the disk holds and drops the user's edits (the editor can undo that). */
  reload(): Promise<void> {
    return this.inTurn(async () => {
      const disk = (await this.doc.changed())?.disk ?? this.doc.text
      await this.offer('disk', disk, disk)
    })
  }

  /** Puts both changes into the text, with markers where they meet. */
  merge(): Promise<void> {
    return this.inTurn(async () => {
      const disk = (await this.doc.changed())?.disk
      if (disk === undefined || disk === null) return
      const { text, conflicts } = await this.merged(disk)
      await this.offer(conflicts ? 'conflicts' : 'merged', text, disk)
    })
  }

  private merged = (disk: string) => merge(this.doc.text, this.text, disk, { mine: word('code.side_mine'), disk: word('code.side_disk') })

  /** What the disk holds now; null when that is no text. */
  async disk(): Promise<string | null> {
    const changed = await this.doc.changed()
    return changed ? changed.disk : this.doc.text
  }

  /** Something happened to the file, perhaps by this end's own saving. */
  check(): Promise<void> {
    return this.inTurn(async () => {
      const changed = await this.doc.changed()
      if (this.isClosed) return
      if (!changed) {
        // As it was before: the reason to wait is gone.
        if (this.held === 'gone' || this.held === 'changed') {
          this.release()
          if (this.isDirty) this.autosave()
        }
        return
      }
      await this.met(changed.disk)
    })
  }

  /** The disk holds something else than what this text was made from. */
  private async met(disk: string | null): Promise<void> {
    if (disk === null) return this.hold('gone')
    // When it is not taken, the user typed meanwhile.
    if (!this.isDirty && (await this.offer('disk', disk, disk))) return
    // Without git there is nothing to bring them together with.
    const merged = await this.merged(disk).catch(() => null)
    if (!merged || merged.conflicts) return this.hold('changed')
    if (this.isClosed) {
      this.set(this.version, merged.text)
      this.doc.reload(disk)
      return this.write()
    }
    if (!(await this.offer('merged', merged.text, disk))) this.autosave()
  }

  private hold(held: Exclude<Held, null>, problem: string | null = null): void {
    // Another failure to write is nothing new.
    if (held !== 'failed' || this.held !== 'failed') this.revision++
    this.held = held
    this.problem = problem
    if (this.isDirty) this.putAside()
    this.tell()
  }

  private release(): void {
    this.held = null
    this.problem = null
    this.tell()
  }

  private offer(kind: Offer['kind'], text: string, disk: string | null): Promise<boolean> {
    this.offered?.answered(false)
    if (this.isClosed) return Promise.resolve(false)
    return new Promise((answered) => {
      const offer: Offer = { id: ++this.offers, kind, text, over: this.version }
      this.offered = { ...offer, disk, answered }
      this.send({ offer })
    })
  }

  /** The window took an offer, and its text is now `version`; null: the user typed on. */
  answer(id: number, version: number | null): void {
    const offered = this.offered
    if (offered?.id !== id) return
    this.offered = null
    if (version === null || this.version !== offered.over) return offered.answered(false)
    const { kind, text, disk } = offered
    this.pending = []
    this.held_text = text
    this.version = version
    if (disk !== null) this.doc.reload(disk)
    if (kind === 'disk') this.isSaved(version)
    else {
      this.held = kind === 'conflicts' ? 'merging' : null
      this.problem = null
      this.tell()
      if (kind === 'merged') this.autosave()
      else if (kind === 'conflicts') this.keepDraft()
    }
    offered.answered(true)
  }

  private isSaved(version: number): void {
    this.saved = version
    this.isRewritten = false
    this.held = null
    this.problem = null
    this.drafts.drop(this.at.root, this.at.path)
    this.tell()
    this.wasSaved()
  }

  private async write(asked = false): Promise<void> {
    this.autosave.cancel()
    if (!this.isDirty || this.doc.read_only || this.held === 'changed' || this.held === 'gone') return
    const { version, text } = this
    // Half of a merge is nothing an agent or a compiler should read; it can be saved by hand.
    if (this.held === 'merging' && !asked && hasMarkers(text)) return this.keepDraft()
    // Edited back to what the file holds.
    if (text === this.doc.text && !this.isRewritten) return this.isSaved(version)
    try {
      const saved = await this.doc.save(textForSave(text, this.eol, false))
      if (saved.kind === 'conflict') await this.met(saved.disk)
      else if (saved.kind === 'saved') this.isSaved(version)
    } catch (e) {
      this.hold('failed', why(e))
    }
  }

  /** Writes what is not saved yet, unless something holds it. */
  flush(): Promise<void> {
    return this.inTurn(() => this.write())
  }

  private keepDraft(): void {
    this.putAside.cancel()
    if (this.isDirty) this.drafts.keep(this.at.root, { path: this.at.path, base: this.doc.text, text: this.text })
  }

  /**
   * The editor is gone. The text goes into its file; when that cannot be, it is kept for the next time the file is opened, or as a copy
   * in `recovered` when there is no file any more. Tells which.
   */
  close(recovered: string): Promise<{ kept: 'draft' | 'copy'; file: string } | null> {
    this.isClosed = true
    this.offered?.answered(false)
    this.offered = null
    return this.inTurn(async () => {
      // A held text is written after all when what held it is over.
      if (this.held !== 'gone') await this.write()
      this.autosave.cancel()
      this.putAside.cancel()
      if (!this.isDirty || this.doc.read_only) return null
      if (this.held === null || this.held === 'gone') {
        const copy = await this.doc.leave(textForSave(this.text, this.eol, false), recovered, this.held === 'gone')
        this.drafts.drop(this.at.root, this.at.path)
        return copy === null ? null : { kept: 'copy', file: copy }
      }
      this.keepDraft()
      return { kept: 'draft', file: path.join(this.at.root, this.at.path) }
    })
  }

  /** The file is renamed by `move`: what is not saved is written before, and edits go on in the new place. */
  moved(place: () => string, move: () => Promise<void>): Promise<void> {
    return this.inTurn(async () => {
      if (!this.held) await this.write()
      await move()
      const to = place()
      const next = await TextDocument.open(path.join(this.at.root, to))
      if (!next) return this.hold('gone')
      const wasHeld = this.held && this.isDirty
      this.drafts.drop(this.at.root, this.at.path)
      next.reload(this.doc.text)
      this.doc = next
      this.at.path = to
      if (wasHeld) this.keepDraft()
      this.send({ moved: to })
    })
  }

  private tell(): void {
    if (!this.isClosed) this.send({ state: this.state() })
  }

  /** Work nobody waits for. */
  private later(job: () => Promise<void>): void {
    this.inTurn(job).catch((e: unknown) => logWarn(`${this.at.path}: ${reason(e)}`))
  }

  /** What is done with the file goes one after another; an answer to an offer does not wait. */
  private inTurn<T>(job: () => T | Promise<T>): Promise<T> {
    const done = this.turn.then(job)
    this.turn = done.catch(() => {})
    return done
  }
}

function apply(text: string, changes: readonly TextChange[]): string {
  const parts: string[] = []
  let at = 0
  for (const [from, to, insert] of changes) {
    parts.push(text.slice(at, from), insert)
    at = to
  }
  parts.push(text.slice(at))
  return parts.join('')
}
