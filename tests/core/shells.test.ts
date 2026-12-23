import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pane, paneSession } from '../../src/core/panes'
import { setHistory, Shells, shellCommand, type ShellEntry } from '../../src/core/shells'
import { Store } from '../../src/core/store'
import * as termSettings from '../../src/core/term_settings'
import { core, type FakeSession } from './fake_term'

vi.mock('../../src/core/term', async () => (await import('./fake_term')).term)
const { terminalEnv } = vi.hoisted(() => ({ terminalEnv: vi.fn(async () => [['A', '1'], ['COSMO_PANE_ID', ''], ['B', '2']]) }))
vi.mock('../../src/core/project_env', () => ({ terminalEnv }))
vi.mock('../../src/core/foreground', () => ({ probe: async () => new Map() }))

let root: string
let store: Store
const open: Shells[] = []
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-shells-')))
  vi.stubEnv('COSMO_CONFIG_DIR', path.join(root, 'config'))
  store = new Store(root)
  core.reset()
  terminalEnv.mockClear()
  setHistory(false)
})
afterEach(async () => {
  await Promise.all(open.splice(0).map((shells) => shells.shutdown()))
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const save = (ids: string[], layouts: Pane[] = [], cwd = root): void => {
  store.writeJson('runs/terminals.json', ids.map((id, i) => ({ id, n: i + 1, cwd })))
  store.writeJson('runs/terminal-panes.json', layouts)
}
const saved = <T>(name: string): T => JSON.parse(fs.readFileSync(store.path(`runs/${name}.json`), 'utf8')) as T
const restore = (how: 'restore' | 'restoreWaiting' = 'restore'): Shells => {
  const shells = Shells[how](store)
  open.push(shells)
  return shells
}
const session = (shells: Shells, id: string): FakeSession => shells.get(id)!.session as unknown as FakeSession
const status = (shells: Shells): string[] => shells.list().map((shell) => shell.status)
const settled = (shells: Shells): Promise<void> => vi.waitFor(() => expect(status(shells)).not.toContain('starting'))
/** Holds every start back; call the result to let them go. */
const holdStarts = (): (() => void) => {
  const { promise, resolve } = Promise.withResolvers<void>()
  core.hold = promise
  return resolve
}

describe('opening', () => {
  it('shows a terminal at once and types into it, in order, when its shell is there', async () => {
    const shells = restore()
    const letGo = holdStarts()
    const id = shells.open(root)
    expect(shells.get(id)).toMatchObject({ status: 'starting', session: null, error: null })
    expect(shells.live(id)).toBe(true)
    expect([shells.input(id, 'one\r'), shells.paste(id, 'two'), shells.runLine(id, 'three'), shells.input(id, 'four')]).toEqual([true, true, true, true])
    expect(shells.input('nope', 'x')).toBe(false)
    letGo()
    await settled(shells)
    expect(session(shells, id).got).toEqual(['one\r', 'paste two'])
    // A command line waits for the prompt, and what is typed now for the command line.
    shells.input(id, 'five')
    session(shells, id).print('$ ')
    await vi.waitFor(() => expect(session(shells, id).got).toEqual(['one\r', 'paste two', 'three\r', 'four', 'five']))
    // Commands bound to keys run again and again, without a wait.
    for (let i = 0; i < 3; i++) shells.runLine(id, 'make')
    expect(session(shells, id).got.slice(5)).toEqual(['make\r', 'make\r', 'make\r'])
  })

  it('gives a shell the workspace’s variables, its own id and a real size', async () => {
    const shells = restore()
    const [a, b] = [shells.open(root), shells.open(root)]
    await settled(shells)
    const { args } = session(shells, a)
    expect(args.slice(2)).toEqual([root, [['A', '1'], ['COSMO_PANE_ID', a], ['B', '2']], 100, 30, null])
    expect((session(shells, b).args[3] as string[][])[1]).toEqual(['COSMO_PANE_ID', b])
  })

  it('is refused at once where no shell can start', async () => {
    const shells = restore()
    expect(() => shells.open(path.join(root, 'gone'))).toThrow(/is missing/)
    const limit = termSettings.TerminalSettings.terminalLimit(termSettings.get())
    core.live = limit - 1
    const letGo = holdStarts()
    shells.open(root)
    // The one that still starts counts.
    expect(() => shells.open(root)).toThrow(String(limit))
    expect(shells.list()).toHaveLength(1)
    letGo()
    await settled(shells)
    expect(status(shells)).toEqual(['running'])
  })

  it('says why a shell did not start', async () => {
    const shells = restore()
    core.fails = 'no such shell'
    const id = shells.open(root)
    shells.input(id, 'x')
    await settled(shells)
    expect(shells.get(id)).toMatchObject({ status: 'failed', error: 'no such shell' })
    expect([shells.live(id), shells.input(id, 'x')]).toEqual([false, false])
  })

  it('closing a terminal, or the workspace, ends a shell that comes later', async () => {
    const shells = restore()
    const letGo = holdStarts()
    const id = shells.open(root)
    shells.open(root)
    await vi.waitFor(() => expect(core.asked).toBe(2))
    shells.close(id)
    const leaving = shells.shutdown()
    letGo()
    await leaving
    await vi.waitFor(() => expect(core.started.map((s) => s.forgotten)).toEqual([true, true]))
  })

  it('a terminal closed at once starts no shell', async () => {
    const shells = restore()
    shells.close(shells.open(root))
    await settled(shells)
    shells.open(root)
    await settled(shells)
    expect(core.asked).toBe(1)
  })

  it('closing the workspace is done when its shells have ended', async () => {
    const shells = restore()
    const id = shells.open(root)
    await settled(shells)
    let end = (): void => {}
    core.ending = new Promise<void>((go) => (end = go))
    const leaving = shells.shutdown().then(() => session(shells, id).killed)
    setTimeout(end, 20)
    expect(await leaving).toBe(true)
  })
})

describe('restoring', () => {
  it('finds shells that still run and starts the others, from one listing and with one look at the secrets', async () => {
    save(['a', 'b', 'c'])
    core.running = ['b']
    const shells = restore()
    expect(status(shells)).toEqual(['starting', 'starting', 'starting'])
    await settled(shells)
    expect(shells.list().map(({ id }) => session(shells, id).args[0] === 'attached')).toEqual([false, true, false])
    expect([core.listings, core.started.length, terminalEnv.mock.calls.length]).toEqual([1, 2, 1])
  })

  it('in the background, shells wait until they are needed', async () => {
    save(['a', 'b', 'c', 'd', 'e'])
    core.running = ['e']
    const shells = restore('restoreWaiting')
    await settled(shells)
    expect(status(shells)).toEqual(['waiting', 'waiting', 'waiting', 'waiting', 'running'])
    expect([core.started.length, terminalEnv.mock.calls.length, shells.live('a'), shells.take('a')]).toEqual([0, 0, true, null])
    shells.input('a', 'x')
    shells.wake('b')
    await settled(shells)
    expect(status(shells)).toEqual(['running', 'running', 'waiting', 'waiting', 'running'])
    expect(session(shells, 'a').got).toEqual(['x'])
    const { listings } = core
    shells.wakeAll()
    await settled(shells)
    expect([core.listings - listings, ...status(shells)]).toEqual([1, 'running', 'running', 'running', 'running', 'running'])
  })

  it('one that is needed while the workspace is restored does not wait', async () => {
    save(['a', 'b'])
    const letGo = holdStarts()
    const shells = restore('restoreWaiting')
    shells.input('b', 'x')
    letGo()
    await settled(shells)
    expect([...status(shells), ...session(shells, 'b').got]).toEqual(['waiting', 'running', 'x'])
  })

  it('a workspace shown while it is restored does not wait', async () => {
    save(['a', 'b'])
    const letGo = holdStarts()
    const shells = restore('restoreWaiting')
    shells.wakeAll()
    letGo()
    await settled(shells)
    expect(status(shells)).toEqual(['running', 'running'])
  })

  it('a folder that is gone keeps the terminal, with the reason', async () => {
    save(['a'], [], path.join(root, 'gone'))
    const shells = restore()
    await settled(shells)
    expect(shells.get('a')).toMatchObject({ status: 'failed', error: expect.stringContaining('is missing') as string })
  })

  it('keeps what a newer version wrote, and skips what it cannot read', async () => {
    store.writeJson('runs/terminals.json', [{ id: 'a', n: 1, cwd: root, colour: 'red' }, { id: 7 }, 'odd'])
    store.writeJson('runs/terminal-panes.json', [{ weight: 1, node: { hologram: 'a' } }, { weight: 1, node: { split: { axis: 'row', children: [] } } }])
    const shells = restore()
    expect([shells.list().length, shells.layouts()]).toEqual([1, [Pane.terminal('a')]])
    shells.rename('a', 'build')
    expect(saved('terminals')).toEqual([{ id: 'a', n: 1, cwd: root, colour: 'red', name: 'build' }])
  })
})

describe('ending', () => {
  it('a shell that exits closes its terminal, and tells which pane has its place', async () => {
    save(['a', 'b', 'c'])
    const shells = restore()
    await settled(shells)
    shells.movePane('b', { beside: 'a', axis: 'row', before: false })
    const closed: unknown[] = []
    shells.on('closed', (event) => closed.push(event))
    session(shells, 'b').end()
    session(shells, 'c').end()
    shells.close('a')
    expect(closed).toEqual([{ id: 'b', next: 'a' }, { id: 'c', next: null }, { id: 'a', next: null }])
    expect([shells.list(), shells.layouts(), saved('terminals')]).toEqual([[], [], []])
  })

  it('a shell lost with the background core starts over below its screen, also for the core', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    try {
      const shells = restore()
      const id = shells.open(root)
      await settled(shells)
      const first = session(shells, id)
      first.print(' with work')
      vi.advanceTimersByTime(60_000)
      first.end(true)
      shells.input(id, 'typed')
      expect(status(shells)).toEqual(['starting'])
      await settled(shells)
      const second = session(shells, id)
      expect([second === first, String(second.args.at(-1)), second.got]).toEqual([false, 'screen with work', ['typed']])
      // One that is lost again and again is left.
      second.end(true)
      expect(shells.get(id)).toMatchObject({ status: 'failed' })
      expect(shells.list()).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('one that ended before it could be shown again gets a new shell', async () => {
    save(['a'])
    core.running = ['a']
    const shells = restore()
    await settled(shells)
    const old = session(shells, 'a')
    old.end(true)
    await settled(shells)
    expect([...status(shells), session(shells, 'a') === old, old.forgotten]).toEqual(['running', false, true])
  })

  it('the window goes and the background core stays: its shells go on', async () => {
    const shells = restore()
    const kept = shells.open(root)
    const temporary = shells.splitIn(kept, 'row', null, ['less', ['log']])
    await settled(shells)
    const [a, b] = [session(shells, kept), session(shells, temporary)]
    await shells.detach()
    expect([a.killed, b.killed]).toEqual([false, true])
    a.end()
    expect(saved<ShellEntry[]>('terminals').map((entry) => entry.id)).toEqual([kept])
  })

  it('keeps the screens only when the user wants that', async () => {
    const file = store.path('runs/terminal-history/a.vt')
    save(['a'])
    setHistory(true)
    let shells = restore()
    await settled(shells)
    session(shells, 'a').shows = 'kept'
    await shells.shutdown()
    expect(fs.readFileSync(file, 'utf8')).toBe('kept')
    shells = restore()
    await settled(shells)
    expect(String(session(shells, 'a').args.at(-1))).toBe('kept')
    session(shells, 'a').shows = 'x'.repeat(8 * 1024 * 1024 + 1)
    await shells.shutdown()
    await vi.waitFor(() => expect(fs.existsSync(file)).toBe(false))
    fs.writeFileSync(file, 'old')
    setHistory(false)
    await restore().shutdown()
    expect(fs.existsSync(path.dirname(file))).toBe(false)
  })
})

describe('layouts', () => {
  const split = (first: string, ...more: ['row' | 'column', string][]): Pane => {
    const pane = Pane.terminal(first)
    let last = first
    for (const [axis, id] of more) {
      Pane.split(pane, last, axis, id)
      last = id
    }
    return pane
  }
  const shown = (shells: Shells): string[] => shells.layouts().map((pane) => Pane.terminals(pane).join())

  it('hold exactly the terminals', () => {
    save(['a', 'b', 'c', 'd'], [split('a', ['row', 'b'], ['column', 'zz']), split('b', ['row', 'c'])])
    const shells = restore()
    expect(shown(shells)).toEqual(['a,b', 'c', 'd'])
    shells.close('a')
    expect(shells.layout('b')).toEqual(Pane.terminal('b'))
    expect([saved<Pane[]>('terminal-panes').length, shells.layout('zz')]).toEqual([3, null])
  })

  it('move with their shells', async () => {
    save(['a', 'b', 'c'], [split('a', ['row', 'b']), split('c')])
    const shells = restore()
    await settled(shells)
    expect(shells.movePane('b', null)).toBe(true)
    expect(shown(shells)).toEqual(['a', 'b', 'c'])
    expect(shells.movePane('b', null)).toBe(false)
    expect(shells.movePane('c', { beside: 'a', axis: 'column', before: true })).toBe(true)
    expect(shown(shells)).toEqual(['c,a', 'b'])
    expect([shells.movePane('c', { beside: 'c', axis: 'row', before: false }), shells.movePane('zz', null)]).toEqual([false, false])
    expect([shells.moveLayout('b', 1), shown(shells)]).toEqual([true, ['b', 'c,a']])
    expect([shells.moveLayout('zz', 1), shells.moveLayout('b', 2)]).toEqual([false, false])
    expect(saved<Pane[]>('terminal-panes')).toEqual(shells.layouts())

    const elsewhere = new Store(fs.mkdtempSync(path.join(root, 'other-')))
    const other = Shells.restore(elsewhere)
    open.push(other)
    const running = session(shells, 'c')
    const c = shells.take('c')!
    other.adopt(c)
    expect([shown(shells), shown(other), other.get('c')?.entry.n]).toEqual([['b', 'a'], ['c'], 1])
    expect(session(other, 'c')).toBe(running)
    // It is the other's now.
    running.end()
    expect([shells.list().length, other.list().length]).toEqual([2, 0])
  })

  it('open beside a terminal, in its folder; a pane for one program is not saved', async () => {
    const shells = restore()
    const id = shells.open(root)
    const events: unknown[] = []
    shells.on('layouts', () => events.push('layouts'))
    const beside = shells.split(id, 'column')
    const editor = shells.splitIn(id, 'row', null, ['vi', ['x']])
    expect([shown(shells), shells.get(editor)?.temp, events.length]).toEqual([[`${id},${editor},${beside}`], true, 2])
    expect(saved<ShellEntry[]>('terminals').map((entry) => entry.id)).toEqual([id, beside])
    expect(Pane.terminals(saved<Pane[]>('terminal-panes')[0]!)).toEqual([id, beside])
    expect(() => shells.split('nope', 'row')).toThrow(/no terminal/)
    expect(shells.editLayout(id, (layout) => Pane.resize(layout, [], 0, 0.1))).toBe(true)
    expect(shells.editLayout(id, () => false)).toBe(false)
    await settled(shells)
    expect(session(shells, editor).args.slice(0, 2)).toEqual(['vi', ['x']])
  })

  it('a tab keeps its name, colour and place at the front, also in the file', () => {
    save(['a', 'b', 'c'])
    const shells = restore()
    const order = (): string => shells.layouts().map((tab) => Pane.terminals(tab)[0]).join('')
    shells.dress('b', { pinned: true, color: 'green' })
    shells.dress('c', { pinned: true, name: 'server' })
    expect(order()).toBe('bca')
    // Those at the front stay before the others.
    shells.moveTo('a', 0)
    expect(order()).toBe('bca')
    shells.moveTo('c', 0)
    expect(order()).toBe('cba')
    shells.split('c', 'row')
    expect(saved<object[]>('terminal-panes')[0]).toMatchObject({ name: 'server', pinned: true })
    shells.dress('c', { name: null, pinned: null })
    expect(order()).toBe('bca')
    expect(saved<object[]>('terminal-panes')[1]).not.toHaveProperty('name')
    expect(restore().layouts()[0]).toMatchObject({ color: 'green', pinned: true })
  })

  it('shows an agent’s session between the terminals', async () => {
    save(['a'])
    const shells = restore()
    const pane = shells.showSession('r1', { beside: 'a', axis: 'row', before: false })
    expect([paneSession(pane), shells.get(pane), Pane.terminals(shells.layouts()[0]!)]).toEqual(['r1', null, ['a', pane]])
    expect(shells.showSession('r1', null)).toBe(pane)
    await shells.shutdown()
    const again = restore()
    expect(Pane.terminals(again.layouts()[0]!)).toEqual(['a', pane])
    again.close(pane)
    expect(Pane.terminals(again.layouts()[0]!)).toEqual(['a'])
  })

  it('brings closed terminals back with the shells they had', async () => {
    save(['a', 'b', 'c'], [{ weight: 1, node: { split: { axis: 'row', children: [{ weight: 2, node: { terminal: 'a' } }, { weight: 1, node: { terminal: 'b' } }] } } }, Pane.terminal('c')])
    const shells = restore()
    await settled(shells)
    const before = structuredClone(shells.layouts())
    const shell = session(shells, 'a')
    const one = shells.setAside(['a'])!
    expect([shells.get('a'), shell.forgotten, saved<ShellEntry[]>('terminals').length]).toEqual([null, false, 2])
    shells.bringBack(one)
    expect([shells.layouts(), session(shells, 'a') === shell]).toEqual([before, true])

    const tab = shells.setAside(['a', 'b'])!
    expect(shells.layouts()).toHaveLength(1)
    shells.bringBack(tab)
    expect(shells.layouts()).toEqual(before)

    // Its neighbour went meanwhile: it comes back alone. One that ended does not come back.
    const last = shells.setAside(['b'])!
    shells.close('a')
    shells.bringBack(last)
    expect(shells.layouts().map((l) => Pane.terminals(l))).toEqual([['b'], ['c']])
    const ended = shells.setAside(['b'])!
    ;(ended.shells[0]!.session as unknown as FakeSession).end()
    shells.bringBack(ended)
    expect(shells.list().map((s) => s.id)).toEqual(['c'])

    const gone = shells.setAside(['c'])!
    shells.letGo(gone)
    expect((gone.shells[0]!.session as unknown as FakeSession).forgotten).toBe(true)
  })

  it('names stay, and an empty one goes', () => {
    save(['a'])
    const shells = restore()
    shells.rename('a', '  build  ')
    expect([shells.get('a')?.entry.name, saved<ShellEntry[]>('terminals')[0]?.name]).toEqual(['build', 'build'])
    shells.rename('a', ' ')
    expect('name' in saved<ShellEntry[]>('terminals')[0]!).toBe(false)
  })
})

it('the shell is the one the settings choose', () => {
  const settings = { ...termSettings.get(), shell: 'custom' as const, custom_shell: ' /opt/fish ', shell_args: ['-l', ' ', '-i'] }
  expect(shellCommand(settings)).toEqual(['/opt/fish', ['-l', '-i']])
  // Without a program it is the system's.
  expect(shellCommand({ ...settings, custom_shell: ' ' })).toEqual(shellCommand({ ...settings, shell: 'system' }))
  if (process.platform === 'win32') {
    expect([shellCommand(settings, 'cmd')[0], shellCommand(settings, 'wsl')[0]]).toEqual(['cmd.exe', 'wsl.exe'])
    return
  }
  vi.stubEnv('SHELL', '/bin/zsh')
  expect(shellCommand({ ...settings, shell_mode: 'login' }, 'system')).toEqual(['/bin/zsh', ['-l']])
  expect(shellCommand({ ...settings, shell_mode: 'non_login' }, 'system')).toEqual(['/bin/zsh', []])
  vi.stubEnv('SHELL', '/opt/bin/nu')
  expect(shellCommand({ ...settings, shell_mode: 'login' }, 'system')).toEqual(['/opt/bin/nu', []])
})
