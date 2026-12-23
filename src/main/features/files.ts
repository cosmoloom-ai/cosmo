import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { clipboard, shell } from 'electron'
import { blameLine } from '../../core/editor_settings'
import { compare, createDir, createFile, duplicate, import_, listFolder, moveInto, rename, saveFile } from '../../core/files'
import { type DiffLine } from '../../core/git'
import { newId } from '../../core/model'
import { detect, openAt, openFileAt } from '../../core/open_in'
import * as review_notes from '../../core/review_notes'
import { bool, fields, optStr, strs } from '../../core/util/fields'
import { coalesce } from '../../core/util/timing'
import type { BlameInfo, CodeView, DocumentPatch, FileChanges, FilePlace, FolderEntry, GitLetters, Opened, TextChange, Undoable } from '../../shared/files'
import type { SessionKey } from '../../shared/session'
import type { App } from '../app'
import { fileChanges, fileDiff, gitLetters } from '../files/changes'
import { snapshot, stream } from '../ipc/live'
import { text } from '../text'

/** Files the system's own program may open from here; anything else could be one that runs. */
const SAFE_TO_OPEN = /\.(pdf|png|jpe?g|gif|webp|bmp|ico|tiff?|svg|csv|tsv|md|markdown|txt|ipynb|docx?|xlsx?|pptx?|odt|ods|mp4|mov|mp3|wav)$/i
/** Parts of a PDF are asked for one by one; none is larger. */
const LARGEST_PART = 8 << 20
const LARGEST_PICTURE = 64 << 20
/** Where the PDF reader's package has what it asks for. */
const PDF_DATA: Readonly<Record<string, string>> = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' }
const VIEW_FILE = 'runs/code-view.json'

const readView = (raw: unknown): CodeView => {
  const f = fields(raw)
  return { tabs: strs(f.tabs), active: optStr(f.active), other: optStr(f.other), is_right: bool(f.is_right), open: strs(f.open), recent: strs(f.recent) }
}

/** Lines of a file with what the user says about them. */
export interface LineNote {
  path: string
  start: number
  line: number
  /** The text of the last line. */
  anchor: string
  comment: string
}

/**
 * HERE the editor's lines and pictures go to an agent: the one place to change when talking to a session changes. `words` is the whole
 * message; the session gets it as if the user had written it in its chat.
 */
export function sendToAgent(app: App, to: SessionKey, words: string): void {
  app.sessions.of(to.root).sendFromChat(to.id, words, false)
}

/** The project's files: the tree, the editor and the viewers. Every path is checked against the open workspaces (`Roots`). */
export const filesFeature = (app: App) => {
  const { documents, watch } = app.files
  const roots = () => app.files.roots
  const storeOf = (root: string) => roots().workspace(root).ws.store

  return {
    call: {
      /** A new empty file in the folder `dir`; its path. */
      newFile: (root: string, dir: string, name: string): string => (roots().content(root, `${dir}/${name}`), createFile(root, dir, name)),
      newFolder: (root: string, dir: string, name: string): string => (roots().content(root, `${dir}/${name}`), createDir(root, dir, name)),
      rename(root: string, from: string, name: string): Promise<string> {
        roots().entry(root, from)
        return documents.move(root, from, () => rename(root, from, name))
      },
      /** Moves into the folder `dir`; the new path. */
      move(root: string, from: string, dir: string): Promise<string> {
        roots().entry(root, from)
        roots().content(root, dir)
        return documents.move(root, from, () => moveInto(root, from, dir))
      },
      duplicate: (root: string, rel: string): Promise<string> => (roots().content(root, rel), duplicate(root, rel)),
      /** Copies files from outside into the project. */
      async import(root: string, sources: string[], dir: string): Promise<string[]> {
        roots().content(root, dir)
        const made: string[] = []
        for (const source of sources) made.push(await import_(root, source, dir))
        return made
      },
      remove: (root: string, rel: string): Promise<Undoable> => app.files.remove(root, rel),
      removeForGood: (root: string, rel: string): Promise<void> => app.files.removeForGood(root, rel),
      undo: (id: number): Promise<void> => app.files.undo(id),
      reveal: async (root: string, rel: string): Promise<void> => void (await shell.showItemInFolder(rel ? roots().entry(root, rel) : roots().content(root, ''))),
      /** Copies the whole path; the window knows the relative one itself. */
      copyPath: async (root: string, rel: string): Promise<void> => void (await clipboard.writeText(path.join(roots().content(root, ''), rel))),
      /** Opens a document or a picture in the system's program for it. */
      async openOutside(root: string, rel: string): Promise<void> {
        const file = roots().content(root, rel)
        if (!SAFE_TO_OPEN.test(file)) return shell.showItemInFolder(file)
        const problem = await shell.openPath(file)
        if (problem) throw new Error(problem)
      },
      /** The editors on this computer. */
      editors: async (): Promise<{ id: string; label: string }[]> => (await detect()).map(({ id, label }) => ({ id, label })),
      async openIn(root: string, rel: string, editor: string): Promise<void> {
        const file = roots().content(root, rel)
        const found = (await detect()).find(({ id }) => id === editor)
        if (found) await (rel ? openFileAt(found, root, file) : openAt(found, file))
      },

      // An open file, by the number it was opened with.
      edit: (id: number, version: number, changes: TextChange[]): void => documents.get(id).edit(version, changes),
      setText: (id: number, version: number, content: string): void => documents.get(id).set(version, content),
      /** The window took an offered text, or did not (null). */
      answer: (id: number, offer: number, version: number | null): void => documents.get(id).answer(offer, version),
      save: (id: number): Promise<void> => documents.get(id).save(),
      setEol: (id: number, eol: 'lf' | 'crlf'): void => documents.get(id).setEol(eol),
      overwrite: (id: number): Promise<void> => documents.get(id).overwrite(),
      reload: (id: number): Promise<void> => documents.get(id).reload(),
      merge: (id: number): Promise<void> => documents.get(id).merge(),
      /** What differs between the disk and the editor. */
      async compare(id: number): Promise<DiffLine[]> {
        const document = documents.get(id)
        return compare((await document.disk()) ?? '', document.text)
      },

      diff: (root: string, rel: string): Promise<DiffLine[]> => (roots().content(root, rel), fileDiff(root, rel)),
      async blame(root: string, rel: string, line: number): Promise<BlameInfo | 'uncommitted' | null> {
        roots().content(root, rel)
        const found = await blameLine(root, rel, line)
        if (!found) return null
        return found.uncommitted ? 'uncommitted' : { sha: found.sha, author: found.author, time: found.time, summary: found.summary }
      },

      /** A part of a file's bytes, for a document that is read piece by piece. */
      async bytes(root: string, rel: string, from: number, to: number): Promise<{ size: number; bytes: Uint8Array<ArrayBuffer> }> {
        const handle = await fsp.open(roots().content(root, rel), 'r')
        try {
          const { size } = await handle.stat()
          const length = Math.max(0, Math.min(to, size, from + LARGEST_PART) - from)
          const { buffer, bytesRead } = await handle.read(new Uint8Array(length), 0, length, from)
          return { size, bytes: buffer.subarray(0, bytesRead) }
        } finally {
          await handle.close()
        }
      },
      /** A font or a letter table that a PDF needs and does not hold. */
      async pdfData(kind: string, name: string): Promise<Uint8Array<ArrayBuffer>> {
        const folder = PDF_DATA[kind]
        if (!folder || !/^[\w-]+\.\w+$/.test(name)) throw new Error(`no such data: ${name}`)
        return new Uint8Array(await fsp.readFile(path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), folder, name)))
      },
      /** Keeps a picture the user drew on where an agent can read it; its path. */
      keepPicture(root: string, png: Uint8Array): string {
        if (png.byteLength > LARGEST_PICTURE) throw new Error(text('annotate.too_large'))
        const file = path.join(storeOf(root).runsDir(), 'pictures', `${newId('annotated')}.png`)
        saveFile(file, png)
        return file
      },
      send: (to: SessionKey, words: string): void => sendToAgent(app, to, words),
      /** Sends lines of a file with a comment, and keeps them as a note of the review that was sent. */
      sendLines(root: string, to: SessionKey, { path: rel, start, line, anchor, comment }: LineNote): void {
        const store = storeOf(root)
        const note = review_notes.add(store, root, rel, start, line, anchor, comment)
        const place = start < line ? `${start}-${line}` : String(line)
        sendToAgent(app, to, comment.trim() ? review_notes.formatNotes([note]) : `Look at ${rel}:${place}`)
        review_notes.markSent(store, root, [note.id])
        app.files.documents.emit('saved', { root, path: rel })
      },

      view: (root: string): CodeView => storeOf(root).readJson(VIEW_FILE, readView),
      saveView: (root: string, view: CodeView): void => storeOf(root).writeJson(VIEW_FILE, view)
    },
    live: {
      /** One folder of the tree, without what is below it. */
      folder: snapshot<FilePlace, FolderEntry[]>(({ root, path: rel }) => (roots().content(root, rel), listFolder(root, rel)), ({ root, path: rel }, changed) => {
        const look = coalesce(changed, 60, 500)
        const stops = [
          watch.on(path.join(root, rel), (_name, isNew) => isNew && look()),
          // An ignore file above decides what is grey here.
          roots().workspace(root).ws.events.on('change', ({ domain, ids }) => {
            if (domain === 'git' && (ids.length === 0 || ids.some((id) => /(^|\/)\.(git)?ignore$/.test(id)))) look()
          }),
          look.cancel
        ]
        return () => stops.forEach((stop) => stop())
      }),
      /** What git says of the project's files, for the tree. */
      letters: snapshot<string, GitLetters>((root) => gitLetters(root), (root, changed) => roots().workspace(root).ws.events.on('change', ({ domain }) => {
        if (domain === 'git') changed()
      })),
      /** An open text file: it is saved and watched for as long as somebody follows it. */
      document: stream<FilePlace, Opened, DocumentPatch>((place, send) => documents.follow(place, send)),
      /** What of a file is not committed. */
      changes: snapshot<FilePlace, FileChanges>(({ root, path: rel }) => (roots().content(root, rel), fileChanges(root, rel)), (place, changed) => ofFile(place, changed)),
      /** Counts the changes of a file that is not opened as text (a picture, a PDF), so that it is shown again. */
      version: stream<FilePlace, number, never>((place, send) => {
        let version = Date.now()
        send({ set: version })
        const look = coalesce(() => send({ set: ++version }), 100, 1000)
        const stop = watch.on(path.dirname(roots().content(place.root, place.path)), (name) => (name === null || name === path.basename(place.path)) && look())
        return () => (stop(), look.cancel())
      }),
      /** Lines of a file that were sent to an agent. */
      sent: snapshot<FilePlace, { start: number; line: number; anchor: string }[]>(({ root, path: rel }) => review_notes.list(storeOf(root), root)
        .filter((note) => note.path === rel && note.sent_at !== null && !note.resolved).map(({ start, line, anchor }) => ({ start: start ?? line, line, anchor })), (place, changed) => ofFile(place, changed))
    }
  }

  /** Follows what changes in git and in one file. */
  function ofFile({ root, path: rel }: FilePlace, changed: () => void): () => void {
    const stops = [
      documents.on('saved', (saved) => saved.root === root && saved.path === rel && changed()),
      roots().workspace(root).ws.events.on('change', ({ domain }) => domain === 'git' && changed())
    ]
    return () => stops.forEach((stop) => stop())
  }
}
