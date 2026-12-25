import fsp from 'node:fs/promises'
import { shell } from 'electron'
import * as screens from '../../core/screens'
import { Emitter } from '../../core/util/emitter'
import type { Screen, ScreenAsk, ScreenNote, ScreensState } from '../../shared/screens'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { changeNotes, markSent, newNote, notes, notesText } from '../screens/notes'
import { devices, pageOf, screensOf } from '../screens/page'
import { canvasUrl } from '../screens/protocol'
import { text } from '../text'

const HOLDS_SCREENS = /^\.cosmo(\/ui(\/|$)|$)/

/** The designed screens of the project: what there is, and the user's notes on them. */
export const screensFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const local = new Emitter<{ drawn: string; notes: string }>()
  const bump = (root: string): void => app.workspaces.find(root)?.ws.events.bump('design', ['.cosmo/ui'])
  const screenOf = (root: string, name: string): Screen => {
    const screen = screens.list(storeOf(root)).find((one) => one.name === name)
    if (!screen) throw new Error(text('screens.gone'))
    return screen
  }
  const changeNote = (root: string, screen: string, change: (all: ScreenNote[]) => ScreenNote[]): void => {
    changeNotes(storeOf(root), screenOf(root, screen).name, change)
    local.emit('notes', root)
  }

  return {
    call: {
      /** What was asked for a screen, in words for an agent in a chat. */
      agentText(root: string, ask: ScreenAsk): string {
        const store = storeOf(root)
        const screen = screenOf(root, ask.name)
        return ask.do === 'variant' ? screens.agentRequestVariant(store, screen, ask.request) : screens.agentRequestRevise(store, screen, notesText(store, screen.name, ask.request, ask.notes))
      },
      notesSent(root: string, name: string, ids: string[]): void {
        markSent(storeOf(root), name, ids)
        local.emit('notes', root)
      },
      place(root: string, places: [name: string, x: number, y: number][]): void {
        screens.setPositions(storeOf(root), places)
        bump(root)
      },
      async edit(root: string, name: string, change: Partial<Pick<Screen, 'title' | 'device'>>): Promise<void> {
        const store = storeOf(root)
        screens.save(store, { ...screenOf(root, name), ...change }, await pageOf(store, name))
        bump(root)
      },
      /** Deletes a screen and returns it with its page, for Undo. */
      async remove(root: string, name: string): Promise<{ screen: Screen; html: string }> {
        const store = storeOf(root)
        const kept = { screen: screenOf(root, name), html: await pageOf(store, name) }
        screens.delete_(store, name)
        bump(root)
        return kept
      },
      async restore(root: string, { screen, html }: { screen: Screen; html: string }): Promise<void> {
        screens.save(storeOf(root), screen, html)
        bump(root)
      },
      /** Takes another design in place of the screen it was made for; the two change places. */
      choose(root: string, name: string): string {
        const { name: chosen } = screens.choose(storeOf(root), name)
        bump(root)
        return chosen
      },
      openInBrowser: (root: string, name: string): Promise<string> => shell.openPath(screens.htmlPath(storeOf(root), screenOf(root, name).name)),
      openCanvas: (root: string): Promise<string> => shell.openPath(screens.writeCanvas(storeOf(root))),
      source: (root: string, name: string): Promise<string> => fsp.readFile(screens.htmlPath(storeOf(root), screenOf(root, name).name), 'utf8'),

      addNote(root: string, screen: string, at: ScreenNote['at'], on: string, words: string): string {
        const note = newNote(at, on, words)
        changeNote(root, screen, (all) => [...all, note])
        return note.id
      },
      /** `words` empty: takes it away. */
      editNote: (root: string, screen: string, id: string, words: string): void =>
        changeNote(root, screen, (all) => all.flatMap((note) => (note.id !== id ? [note] : words.trim() ? [{ ...note, text: words.trim(), sent: null }] : [])))
    },
    live: {
      state: snapshot<string, ScreensState>(async (root) => {
        const store = storeOf(root)
        const all = await screensOf(store, () => local.emit('drawn', root))
        return { screens: all, page: canvasUrl(root), canvas: screens.canvasData(all, {}), devices: devices() }
      }, (root, changed) => {
        const stops = [
          app.workspaces.get(root).ws.events.on('change', ({ domain, ids }) => domain === 'design' && (!ids.length || ids.some((id) => HOLDS_SCREENS.test(id))) && changed()),
          local.on('drawn', (at) => at === root && changed()),
          // The words in the page are in the language of the app.
          app.settings.on('change', changed)
        ]
        return () => stops.forEach((stop) => stop())
      }),
      notes: snapshot<string, Record<string, ScreenNote[]>>((root) => notes(storeOf(root)), (root, changed) => local.on('notes', (at) => at === root && changed()))
    }
  }
}
