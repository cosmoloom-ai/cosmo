import { folder } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import { Emitter } from '../../src/core/util/emitter'
import type { App } from '../../src/main/app'
import { screensFeature } from '../../src/main/features/screens'
import { notes } from '../../src/main/screens/notes'
import { screensOf } from '../../src/main/screens/page'

vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {}, shell: {} }))

const page = (title: string): string => `<!DOCTYPE html>\n<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`
let root = ''
let store: Store
let feature: ReturnType<typeof screensFeature>
beforeEach(() => {
  root = folder('screens')
  store = new Store(root)
  store.ensure()
  const ws = { store, events: Object.assign(new Emitter(), { bump: () => {} }) }
  feature = screensFeature({ workspaces: { get: () => ({ root, ws }), find: () => ({ root, ws }) } } as unknown as App)
  screens.save(store, { ...screens.Screen.default(), title: 'Home', name: 'home', prompt: 'The start', device: 'web', x: 100, y: 40 }, page('Home'))
})

it('asks for a change with the notes on the screen that are new', () => {
  const first = feature.call.addNote(root, 'home', { x: 10, y: 20 }, '<h1> "Home"', 'Larger')
  const second = feature.call.addNote(root, 'home', null, '', 'Calmer')
  const words = feature.call.agentText(root, { do: 'change', name: 'home', request: 'Dark', notes: [first] })
  expect(words).toContain('Dark\n\nNotes of the user on this screen:\n1. At <h1> "Home" (10, 20 px from the top left of the page): Larger')
  expect(words).not.toContain('Calmer')
  expect(feature.call.agentText(root, { do: 'change', name: 'home', request: '', notes: [first, second] })).toContain('2. The whole screen: Calmer')
  // Asked for is not sent yet.
  expect(notes(store).home!.map(({ sent }) => sent)).toEqual([null, null])
  feature.call.notesSent(root, 'home', [first])
  expect(notes(store).home!.map(({ sent }) => sent !== null)).toEqual([true, false])
  // A note that says something else is new again.
  feature.call.editNote(root, 'home', first, 'Smaller')
  expect(notes(store).home![0]).toMatchObject({ text: 'Smaller', sent: null })
  expect(() => feature.call.agentText(root, { do: 'variant', name: 'gone', request: '' })).toThrow()
})

// F6
it('reads the states of a page again when it was written twice within one tick of the clock', async () => {
  const states = async (): Promise<string[]> => (await screensOf(store, () => {}))[0]!.states
  const write = (names: string): void => {
    const file = screens.htmlPath(store, 'home')
    fs.writeFileSync(file, page('Home').replace('<head>', `<head><meta name="cosmo-states" content="${names}">`))
    fs.utimesSync(file, 1_700_000_000, 1_700_000_000)
  }
  write('empty')
  // With its picture there, no browser is started to draw one.
  const picture = screens.thumbPath(store, screens.list(store)[0]!)
  fs.mkdirSync(path.dirname(picture), { recursive: true })
  fs.writeFileSync(picture, '')
  const before = await states()
  write('empty, full')
  expect((await states()).length).toBe(before.length + 1)
})
