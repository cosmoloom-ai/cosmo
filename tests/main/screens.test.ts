import { folder } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { AppConfig } from '../../src/core/config'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import { ScreenJobs } from '../../src/main/screens/jobs'
import { screensOf } from '../../src/main/screens/page'
import { changeNotes, newNote, notes, notesText } from '../../src/main/screens/notes'
import type { ScreenAsk } from '../../src/shared/screens'

const agent = vi.hoisted(() => ({ asked: [] as string[], reply: (_prompt: string): string | Promise<string> => '' }))
vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {} }))
vi.mock('../../src/core/providers', async (original) => ({
  ...(await original<typeof import('../../src/core/providers')>()),
  complete: async (_settings: unknown, _model: string, prompt: string) => {
    agent.asked.push(prompt)
    return agent.reply(prompt)
  }
}))

const page = (title: string): string => `<!DOCTYPE html>\n<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`
let root = ''
let store: Store
let jobs: ScreenJobs
let wrote: { screen: string | null; error: string | null }[] = []
beforeEach(() => {
  root = folder('screens')
  store = new Store(root)
  store.ensure()
  agent.asked = []
  wrote = []
  jobs = new ScreenJobs(() => store, { get: () => ({ ...AppConfig.default(), default_agent_chosen: true }) } as never)
  jobs.on('wrote', ({ screen, error }) => wrote.push({ screen, error }))
  screens.save(store, { ...screens.Screen.default(), title: 'Home', name: 'home', prompt: 'The start', device: 'web', x: 100, y: 40 }, page('Home'))
})
const html = (name: string): string => fs.readFileSync(screens.htmlPath(store, name), 'utf8')
const ask = async (what: ScreenAsk): Promise<void> => {
  jobs.add(root, what, null)
  await vi.waitFor(() => expect(jobs.of(root).filter(({ state }) => state !== 'failed')).toEqual([]))
}

it('changes a screen with the notes on it, and takes the change back', async () => {
  changeNotes(store, 'home', () => [newNote({ x: 10, y: 20 }, '<h1> "Home"', 'Larger'), newNote(null, '', 'Calmer')])
  const [first, second] = notes(store).home!
  expect(notesText(store, 'home', 'Dark', [first!.id, second!.id])).toBe('Dark\n\nNotes of the user on this screen:\n1. At <h1> "Home" (10, 20 px from the top left of the page): Larger\n2. The whole screen: Calmer')
  agent.reply = () => page('Home, dark')
  await ask({ do: 'change', name: 'home', request: 'Dark', notes: [first!.id] })
  expect(agent.asked[0]).toContain('Larger')
  expect(agent.asked[0]).not.toContain('Calmer')
  expect(html('home')).toContain('Home, dark')
  expect(notes(store).home!.map(({ sent }) => sent !== null)).toEqual([true, false])
  expect(jobs.changed(root)).toEqual(['home'])
  jobs.undo(root, 'home')
  expect(html('home')).toBe(page('Home'))
  expect(jobs.changed(root)).toEqual([])
  expect(() => jobs.undo(root, 'home')).toThrow()
})

it('does not write over what somebody changed while the agent was at it', async () => {
  agent.reply = () => {
    fs.writeFileSync(screens.htmlPath(store, 'home'), page('By hand'))
    return page('By the agent')
  }
  await ask({ do: 'change', name: 'home', request: 'Dark', notes: [] })
  expect(html('home')).toBe(page('By hand'))
  expect(jobs.of(root)).toMatchObject([{ screen: 'home', state: 'failed' }])
  expect(wrote).toMatchObject([{ screen: 'home', error: expect.any(String) }])
})

it('makes another design below the first, and one of them is the design in use', async () => {
  agent.reply = () => page('Home, another way')
  await ask({ do: 'variant', name: 'home', request: '' })
  const other = screens.list(store).find(({ variant_of }) => variant_of === 'home')!
  expect(other).toMatchObject({ title: 'Home', x: 100 })
  expect(other.y!).toBeGreaterThan(40)
  expect(screens.chosen(screens.list(store)).map(({ name }) => name)).toEqual(['home'])
  screens.choose(store, other.name)
  expect(screens.chosen(screens.list(store))).toHaveLength(1)
  expect(html('home')).toContain('another way')
})

it('designs one for each device, one after the other, and leaves out what nobody waits for', async () => {
  let at = 0
  agent.reply = async () => {
    await new Promise((done) => setTimeout(done, 10))
    return page(`Sign in ${++at}`)
  }
  jobs.add(root, { do: 'new', request: 'Sign in', devices: ['web', 'mobile', 'tablet'] }, null)
  jobs.drop(root, [jobs.of(root)[2]!.id])
  await vi.waitFor(() => expect(jobs.of(root)).toEqual([]))
  expect(screens.list(store).filter(({ title }) => title.startsWith('Sign in')).map(({ device }) => device).sort()).toEqual(['mobile', 'web'])
})

it('says so when the answer holds no page', async () => {
  agent.reply = () => 'I cannot do that.'
  await ask({ do: 'new', request: 'Sign in', devices: ['web'] })
  expect(jobs.of(root)).toMatchObject([{ state: 'failed', error: expect.stringMatching(/\S/) }])
  expect(screens.list(store)).toHaveLength(1)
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
