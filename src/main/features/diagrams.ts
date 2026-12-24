import { existsSync } from 'node:fs'
import path from 'node:path'
import { BrowserWindow, dialog, shell } from 'electron'
import { before, forgetBefore, hasBefore } from '../../core/diagrams/before'
import type { Difference } from '../../core/diagrams/drift'
import { pathOf } from '../../core/diagrams/files'
import { detect, type Format, import_, type Imported } from '../../core/diagrams/import'
import type { Diagram, Node } from '../../core/diagrams/model'
import { slug } from '../../core/model'
import { replaceFile } from '../../core/store'
import { Emitter } from '../../core/util/emitter'
import type { DiagramFile, DiagramInfo, DiagramNote, DiagramRef, IconPack, SaveResult } from '../../shared/diagrams'
import type { App } from '../app'
import { fileAt } from '../code_links'
import { createDiagram, DiagramList, readDiagram, removeDiagram, replaceDiagram, restoreDiagram, saveDiagram } from '../diagram_files'
import { driftOf } from '../diagram_drift'
import { DiagramIcons } from '../diagram_icons'
import { changeNotes, newNote, notesOf } from '../diagram_notes'
import { changeText } from '../diagram_prompts'
import { snapshot } from '../ipc/live'
import { text } from '../text'

/** Paths a change of which can change a diagram. */
const HOLDS_DIAGRAMS = /^(\.cosmo\/diagrams|diagrams|ux)(\/|$)/

/** After a change of the code a diagram is compared with it this much later. */
const CODE_SETTLES_MS = 1500

/** The diagrams of the open workspaces: their files, and what they are exported to. */
export const diagramsFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const icons = new DiagramIcons()
  const lists = new Map<string, DiagramList>()

  /** Calls `changed` when the file of `key` (without one: any diagram) may have changed on disk. */
  const onFiles = (root: string, changed: () => void, key: string | null = null): (() => void) =>
    app.workspaces.get(root).ws.events.on('change', ({ domain, ids }) => {
      if (domain === 'design' && (!ids.length || ids.some((id) => (key ? id === key || key.startsWith(`${id}/`) : HOLDS_DIAGRAMS.test(id))))) changed()
    })
  const notes = new Emitter<{ change: string }>()
  const seen = new Emitter<{ change: string }>()
  const here = (root: string, changed: () => void) => (at: string): void => {
    if (at === root) changed()
  }

  return {
    call: {
      read: ({ root, key }: DiagramRef): Promise<DiagramFile | null> => readDiagram(storeOf(root), key),
      /** Saves over the version the diagram was made from; when the file holds something else by now, that comes back instead. */
      save: ({ root, key }: DiagramRef, diagram: Diagram, version: string | null): SaveResult => saveDiagram(storeOf(root), key, diagram, version),
      /** Writes over whatever the file holds, and returns the version. */
      replace: ({ root, key }: DiagramRef, diagram: Diagram): string => replaceDiagram(storeOf(root), key, diagram),
      /** Saves a new diagram and returns its key. */
      create: (root: string, name: string, diagram: Diagram): string => createDiagram(storeOf(root), name, diagram),
      async rename({ root, key }: DiagramRef, title: string): Promise<void> {
        const file = await readDiagram(storeOf(root), key)
        if (!file) throw new Error(text('diagrams.gone'))
        const saved = saveDiagram(storeOf(root), key, { ...file.diagram, title }, file.version)
        if ('changed' in saved) throw new Error(text('diagrams.keeps_changing'))
      },
      async duplicate({ root, key }: DiagramRef): Promise<string> {
        const file = await readDiagram(storeOf(root), key)
        if (!file) throw new Error(text('diagrams.gone'))
        const title = text('diagrams.copy_of', { title: file.diagram.title })
        return createDiagram(storeOf(root), title, { ...file.diagram, title })
      },
      /** Deletes the file and returns what it held, for Undo. */
      remove: ({ root, key }: DiagramRef): string => removeDiagram(storeOf(root), key),
      restore: ({ root, key }: DiagramRef, held: string): void => restoreDiagram(storeOf(root), key, held),
      reveal: ({ root, key }: DiagramRef): void => shell.showItemInFolder(pathOf(storeOf(root), key)),

      /** The format of a pasted source; null when it is none the importers know. */
      detect: (source: string): Format | null => detect(source),
      import: (source: string, format: Format): Promise<Imported | null> =>
        import_(source, format, { inputs: text('diagrams.inputs'), outputs: text('diagrams.outputs'), unknown_device: (bus) => text('diagrams.unknown_device', { bus }) }),

      /** Asks where to and writes an exported file; returns its path, or null when the user chose none. */
      async exportFile(root: string, title: string, extension: string, data: string | Uint8Array): Promise<string | null> {
        const { root: folder } = app.workspaces.get(root)
        const docs = path.join(folder, 'docs')
        const { filePath } = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]!, {
          defaultPath: path.join(existsSync(docs) ? docs : folder, `${slug(title)}.${extension}`), filters: [{ name: extension.toUpperCase(), extensions: [extension] }]
        })
        if (!filePath) return null
        replaceFile(filePath, data)
        return filePath
      },
      showFile: (file: string): void => shell.showItemInFolder(file),

      /** What it was before agents changed it; null: the user has seen everything. */
      before: ({ root, key }: DiagramRef): Diagram | null => before(storeOf(root), key),
      seen({ root, key }: DiagramRef): void {
        if (!hasBefore(storeOf(root), key)) return
        forgetBefore(storeOf(root), key)
        seen.emit('change', root)
      },

      /** Where the code is that a box names: a file for each path, folder or pattern; null when there is none (any more). */
      codeOf: (root: string, paths: string[]): Promise<(string | null)[]> => Promise.all(paths.slice(0, 20).map((path) => fileAt(app.workspaces.get(root).root, path))),

      /** A request about a diagram in words, for an agent in a chat. */
      async changeText({ root, key }: DiagramRef, request: string, focus: string[]): Promise<string> {
        const file = await readDiagram(storeOf(root), key)
        if (!file) throw new Error(text('diagrams.gone'))
        return changeText(key, file.diagram, request, focus)
      },

      addNote({ root, key }: DiagramRef, on: string | null, note: string): string {
        const made = newNote(on, note)
        changeNotes(storeOf(root), key, (all) => [...all, made])
        notes.emit('change', root)
        return made.id
      },
      /** `note` empty: takes it away. */
      editNote({ root, key }: DiagramRef, id: string, note: string): void {
        changeNotes(storeOf(root), key, (all) => all.flatMap((one) => (one.id !== id ? [one] : note.trim() ? [{ ...one, text: note.trim(), sent: null }] : [])))
        notes.emit('change', root)
      },
      notesSent({ root, key }: DiagramRef, ids: string[]): void {
        const now = Math.floor(Date.now() / 1000)
        changeNotes(storeOf(root), key, (all) => all.map((one) => (ids.includes(one.id) ? { ...one, sent: now } : one)))
        notes.emit('change', root)
      },

      /** The icons imported packs have for these nodes. */
      packIcons: (nodes: Node[]) => icons.of(nodes),
      searchIcons: (query: string) => icons.search(query),
      /** Imports a pack the user chooses. `unknown`: of which vendor it is has to be asked, then `importPack` goes on with it. */
      async choosePack(kind: 'file' | 'folder'): Promise<{ icons: number } | { unknown: string } | null> {
        const { filePaths: [from] } = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]!, {
          properties: [kind === 'file' ? 'openFile' : 'openDirectory'], ...(kind === 'file' && { filters: [{ name: 'ZIP', extensions: ['zip'] }] })
        })
        return from ? icons.import(from, null) : null
      },
      importPack: (from: string, provider: string) => icons.import(from, provider)
    },
    live: {
      list: snapshot<string, DiagramInfo[]>((root) => {
        const list = lists.get(root) ?? new DiagramList(storeOf(root))
        lists.set(root, list)
        return list.read()
      }, (root, changed) => {
        const stops = [onFiles(root, changed), seen.on('change', here(root, changed))]
        return () => {
          for (const stop of stops) stop()
          lists.delete(root)
        }
      }),
      /** One diagram, for the canvas; null when its file is gone. */
      file: snapshot<DiagramRef, DiagramFile | null>(({ root, key }) => readDiagram(storeOf(root), key), ({ root, key }, changed) => onFiles(root, changed, key)),
      /** Where it differs from the code its boxes name; null: they name none. */
      drift: snapshot<DiagramRef, Difference[] | null>(async ({ root, key }) => {
        const file = await readDiagram(storeOf(root), key)
        return file && driftOf(file.diagram, app.workspaces.get(root).root, root, app.settings.get().project_context)
      }, ({ root, key }, changed) => {
        // Agents save file after file: one look when they pause is enough.
        let timer: NodeJS.Timeout | undefined
        const later = (): void => {
          clearTimeout(timer)
          timer = setTimeout(changed, CODE_SETTLES_MS)
        }
        const stops = [onFiles(root, changed, key), app.workspaces.get(root).ws.events.on('change', ({ domain }) => domain === 'git' && later())]
        return () => {
          clearTimeout(timer)
          for (const stop of stops) stop()
        }
      }),
      notes: snapshot<DiagramRef, DiagramNote[]>(({ root, key }) => notesOf(storeOf(root), key), ({ root }, changed) => notes.on('change', here(root, changed))),
      packs: snapshot<'all', IconPack[]>(() => icons.list(), (_key, changed) => icons.on('change', changed))
    }
  }
}
