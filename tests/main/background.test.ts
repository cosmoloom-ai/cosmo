import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Emitter } from '../../src/core/util/emitter'
import type { App } from '../../src/main/app'

// U7: while no window of Cosmo is in front, nothing looks for ports or for what programs use.

const reads = vi.hoisted(() => ({ ports: 0, use: 0 }))
vi.mock('electron', () => ({ app: { getPath: () => '' }, nativeTheme: {} }))
vi.mock('../../src/core/ports', async (original) => ({ ...(await original<object>()), listeners: () => (reads.ports++, Promise.resolve([])) }))
vi.mock('../../src/core/process_table', async (original) => ({ ...(await original<object>()), processTable: () => Promise.resolve(new Map()) }))
vi.mock('../../src/core/resources', () => ({
  Sampler: class {
    refresh = (): Promise<void> => Promise.resolve(void reads.use++)
    tree = (): number[] => []
    parent = (): null => null
    usage = (): object => ({ cpu: 0, memory: 0, processes: 0 })
    memory = (): number[] => [0, 0]
    load = (): number => 0
  }
}))
const { Ports } = await import('../../src/main/ports')
const { resourcesFeature } = await import('../../src/main/features/resources')
const { treesFeature } = await import('../../src/main/features/trees')
const { Trees } = await import('../../src/main/git/trees')

class Sessions extends Emitter<{ front: boolean; ended: object; change: { root: string } }> {
  inFront = true
  all = (): [] => []
  of = (): object => ({ runs: () => [] })
  setFront(front: boolean): void {
    this.inFront = front
    this.emit('front', front)
  }
}
let sessions: Sessions
let app: App
beforeEach(() => {
  vi.useFakeTimers()
  sessions = new Sessions()
  app = {
    sessions, terminals: Object.assign(new Emitter(), { list: () => ({ terminals: [] }) }), git: { trees: { follow: () => () => {} } },
    workspaces: { all: () => [], get: () => ({ ws: { store: { path: () => '/none', root: () => '/none' } } }) }
  } as unknown as App
})
afterEach(() => void vi.useRealTimers())

it.each<[string, 'ports' | 'use', (app: App) => () => void]>([
  ['the list of ports', 'ports', (app) => new Ports(app).follow(() => {}, true)],
  ['the ports of the worktrees', 'ports', (app) => treesFeature(app).live.facts.open('/shop', () => {})],
  ['the use of the computer', 'use', (app) => resourcesFeature(app).live.now.open('all', () => {})]
])('%s: read again and again while Cosmo is in front, not behind other windows, and at once or soon when it comes back', async (_, what, open) => {
  const during = async (ms: number): Promise<number> => {
    const before = reads[what]
    await vi.advanceTimersByTimeAsync(ms)
    return reads[what] - before
  }
  const close = open(app)
  expect(await during(60_000)).toBeGreaterThan(3)
  sessions.setFront(false)
  await during(100)
  expect(await during(600_000)).toBe(0)
  sessions.setFront(true)
  expect(await during(20_000)).toBeGreaterThan(0)
  close()
  await during(100)
  expect(await during(60_000)).toBe(0)
})

it('the worktrees: read every three seconds at most while files change, and by the clock only in front (G10, U7)', async () => {
  const events = new Emitter<{ change: { domain: string } }>()
  const workspaces = Object.assign(new Emitter<{ change: void }>(), { find: () => null, get: () => ({ ws: { events } }) })
  const trees = new Trees(workspaces as never, sessions as never)
  let told = 0
  const close = trees.follow('/shop', () => told++)
  const during = async (ms: number): Promise<number> => {
    const before = told
    await vi.advanceTimersByTimeAsync(ms)
    return told - before
  }
  // An agent saves ten files a second for nine seconds.
  for (let n = 0; n < 90; n++) {
    events.emit('change', { domain: 'git' })
    await during(100)
  }
  expect(told).toBeGreaterThan(1)
  expect(told).toBeLessThanOrEqual(3)
  await during(5000)
  expect(await during(120_000)).toBeGreaterThan(2)
  sessions.setFront(false)
  await during(5000)
  expect(await during(600_000)).toBe(0)
  sessions.setFront(true)
  expect(await during(3000)).toBe(1)
  close()
  expect(await during(120_000)).toBe(0)
})
