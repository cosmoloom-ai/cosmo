import fsp from 'node:fs/promises'
import { shell } from 'electron'
import { platforms } from '../../core/manifest/platform'
import * as screens from '../../core/screens'
import { Emitter } from '../../core/util/emitter'
import type { PlanAgent } from '../../shared/plan'
import type { Device, Screen, ScreenAsk, ScreenJob, ScreenNote, ScreensState } from '../../shared/screens'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { ScreenJobs } from '../screens/jobs'
import { changeNotes, markSent, newNote, notes, notesText } from '../screens/notes'
import { devices, pageOf, screensOf } from '../screens/page'
import { canvasUrl } from '../screens/protocol'
import { text } from '../text'

const HOLDS_SCREENS = /^\.cosmo(\/(ui|manifest\.json)(\/|$)|$)/

/** The designed screens of the project: what there is, who designs them, and the user's notes on them. */
export const screensFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const jobs = new ScreenJobs(storeOf, app.settings)
  const local = new Emitter<{ drawn: string; notes: string }>()
  const bump = (root: string): void => app.workspaces.find(root)?.ws.events.bump('design', ['.cosmo/ui'])
  jobs.on('wrote', ({ root, does, screen, error }) => {
    bump(root)
    local.emit('notes', root)
    if (error) return app.messages.tell({ title: text('screens.failed'), detail: error, tone: 'err', on: { root, page: { place: 'plan', view: 'screens' } } })
    const title = screens.list(storeOf(root)).find(({ name }) => name === screen)?.title
    app.messages.tell({ title: text(does === 'change' ? 'screens.revised' : 'screens.ready'), ...(title && { detail: title }), tone: 'ok' })
  })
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
      ask: (root: string, ask: ScreenAsk, who: PlanAgent): void => jobs.add(root, ask, who),
      dropJobs: (root: string, ids: string[]): void => jobs.drop(root, ids),
      /** Takes back the last change an agent made to a screen. */
      undo(root: string, name: string): void {
        jobs.undo(root, name)
        bump(root)
      },
      /** The same request in words, for an agent that edits the files itself in a session. */
      agentText(root: string, ask: ScreenAsk): string {
        const store = storeOf(root)
        if (ask.do === 'new') return screens.agentRequestNew(ask.request, ask.devices, screens.chosen(screens.list(store)))
        const screen = screenOf(root, ask.name)
        const words = ask.do === 'change' ? notesText(store, screen.name, ask.request, ask.notes) : `${text('screens.variant_words', { name: screen.name })} ${ask.request}`
        if (ask.do === 'change') {
          markSent(store, screen.name, ask.notes)
          local.emit('notes', root)
        }
        return screens.agentRequestRevise(screen, words)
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
        return { screens: all, page: canvasUrl(root), canvas: screens.canvasData(all, {}), devices: devices(), usual: screens.defaultDevice(store), fixed: devicesFor(platforms(store)), changed: jobs.changed(root) }
      }, (root, changed) => {
        const stops = [
          app.workspaces.get(root).ws.events.on('change', ({ domain, ids }) => domain === 'design' && (!ids.length || ids.some((id) => HOLDS_SCREENS.test(id))) && changed()),
          local.on('drawn', (at) => at === root && changed())
        ]
        return () => stops.forEach((stop) => stop())
      }),
      jobs: snapshot<string, ScreenJob[]>((root) => jobs.of(root), (root, changed) => jobs.on('change', (at) => at === root && changed())),
      notes: snapshot<string, Record<string, ScreenNote[]>>((root) => notes(storeOf(root)), (root, changed) => local.on('notes', (at) => at === root && changed()))
    }
  }
}

/** The devices of the platforms the manifest names. */
const devicesFor = (named: readonly string[]): Device[] =>
  named.flatMap((one): Device[] => (one === 'mobile' ? ['mobile', 'tablet'] : one === 'web' ? ['web'] : ['desktop']))
