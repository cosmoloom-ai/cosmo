import { EventEmitter } from 'node:events'
import type { MenuItemConstructorOptions } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import type { App } from '../../src/main/app'
import type { Quitting } from '../../src/main/quitting'
import { keepTray } from '../../src/main/tray'
import type { Work } from '../../src/shared/work'

/** The menu bar as Cosmo leaves it: null without its icon. */
const bar = vi.hoisted(() => ({ icon: null as { title: string; tip: string; menu: MenuItemConstructorOptions[]; drawn: number } | null }))
vi.mock('../../build/tray.png?asset', () => ({ default: 'tray.png' }))
vi.mock('../../build/tray-template.png?asset', () => ({ default: 'build/tray-template.png' }))
vi.mock('electron', () => {
  const image = { setTemplateImage: () => {} }
  return {
    app: {}, nativeImage: { createFromBuffer: () => image, createFromPath: () => image },
    Menu: { buildFromTemplate: (template: MenuItemConstructorOptions[]) => template },
    Tray: class {
      constructor() { bar.icon = { title: '', tip: '', menu: [], drawn: 0 } }
      on(): void {}
      setTitle(title: string): void { bar.icon!.title = title }
      setToolTip(tip: string): void { bar.icon!.tip = tip }
      setContextMenu(menu: MenuItemConstructorOptions[]): void { Object.assign(bar.icon!, { menu, drawn: bar.icon!.drawn + 1 }) }
      destroy(): void { bar.icon = null }
    }
  }
})

const work = (id: string, title: string, over: Partial<Work> = {}): Work =>
  ({ root: '/w', id, title, agent: 'codex', role: null, status: 'waiting', group: 'turn', now: '', asks: [], branch: null, cwd: '', since: 0, live: true, helpers: [], ...over })

let all: Work[]
let wanted: boolean
let done: unknown[]
let sessions: EventEmitter
let prefs: EventEmitter
beforeEach(() => {
  vi.stubEnv('COSMO_TEST', '')
  vi.useFakeTimers()
  ;[all, wanted, done] = [[], true, []]
  sessions = Object.assign(new EventEmitter(), { work: () => all })
  prefs = Object.assign(new EventEmitter(), { get: () => ({ menu_bar: wanted }) })
  const window = { show: () => done.push('shown'), run: (command: string, of?: unknown) => done.push([command, of]) }
  keepTray(
    { prefs, sessions, window, settings: new EventEmitter(), workspaces: new EventEmitter() } as unknown as App,
    { request: (completely: boolean) => done.push(['quit', completely]) } as unknown as Quitting
  )
  return () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  }
})
const changed = (what: EventEmitter): void => {
  what.emit('change')
  vi.advanceTimersByTime(2000)
}
const press = (label: string): void => (bar.icon!.menu.find((one) => one.label === label)!.click as () => void)()

it('says who waits, and each entry leads to its session', () => {
  expect(bar.icon).toMatchObject({ title: '', tip: 'Cosmo' })
  all = [work('a', 'Cart')]
  changed(sessions)
  expect(bar.icon!.tip).toBe('Cosmo · One agent waits for you')
  if (process.platform === 'darwin') expect(bar.icon!.title).toBe('1')
  press('Cart')
  press('Open Cosmo')
  press('New task…')
  press('Quit completely (stop background agents)')
  expect(done).toEqual([['session.show', { root: '/w', id: 'a', title: 'Cart' }], 'shown', ['task.new', undefined], ['quit', true]])
})

it('is drawn anew only for something new, also when that has the same name', () => {
  all = [work('a', 'Cart')]
  changed(sessions)
  const { drawn } = bar.icon!
  changed(sessions)
  expect(bar.icon!.drawn).toBe(drawn)
  // The first one is answered, and another of the same name waits.
  all = [work('b', 'Cart')]
  changed(sessions)
  press('Cart')
  expect(done).toMatchObject([['session.show', { id: 'b' }]])
})

it('goes and comes with its setting', () => {
  wanted = false
  changed(prefs)
  expect(bar.icon).toBeNull()
  wanted = true
  changed(prefs)
  expect(bar.icon!.menu.map(({ label }) => label)).toContain('Nobody waits for you')
})
