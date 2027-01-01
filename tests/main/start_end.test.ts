import { folder, home, write } from '../core/util/sandbox'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { App } from '../../src/main/app'
import { folderIn } from '../../src/main/command_line'
import { desktopEntry } from '../../src/main/login_item'
import { Quitting } from '../../src/main/quitting'
import { titleOf } from '../../src/main/window_title'
import { Emitter } from '../../src/core/util/emitter'
import { within } from '../limits'

const system = vi.hoisted(() => ({ app: null as unknown as EventEmitter & { quit: () => void }, ended: 0, ask: vi.fn(async () => ({ response: 1 })), kept: [] as unknown[] | Promise<unknown[]>, local: 0, windows: [] as { destroy(): void }[] }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const event = () => ({ stopped: false, preventDefault(this: { stopped: boolean }) { this.stopped = true } })
  // As Electron ends: it may be called off twice.
  const app = Object.assign(new EventEmitter(), {
    quit: () => {
      for (const name of ['before-quit', 'will-quit']) {
        const what = event()
        app.emit(name, what)
        if (what.stopped) return
      }
      system.ended++
    }
  })
  system.app = app
  return { app, BrowserWindow: { getAllWindows: () => system.windows }, dialog: { showMessageBox: system.ask }, powerMonitor: new EventEmitter().setMaxListeners(0) }
})
vi.mock('../../src/core/term', () => ({ localLiveCount: () => system.local, keptSessions: async () => system.kept }))

describe('the end of Cosmo', () => {
  const signals = new EventEmitter()
  beforeEach(() => {
    system.app.removeAllListeners()
    signals.removeAllListeners()
    const on = vi.spyOn(process, 'on').mockImplementation(((name: string, heard: () => void) => (signals.on(name, heard), process)) as typeof process.on)
    Object.assign(system, { ended: 0, kept: [], local: 0, windows: [] })
    system.ask.mockClear()
    return () => on.mockRestore()
  })

  function setup({ agents = 0, terminals = 0, background = false, asks = true, crashed = false, close = async (): Promise<boolean> => true } = {}) {
    const closed: string[] = []
    const show = vi.fn(() => ({ webContents: { isCrashed: () => crashed } }))
    const updater = { stay: vi.fn(), quit: vi.fn(async () => void closed.push('update')) }
    const endAtOnce = vi.fn()
    const quitting = new Quitting({
      window: Object.assign(new Emitter(), { show }), prefs: { get: () => ({ ask_to_quit: asks }) }, settings: { get: () => ({ keep_running_in_background: background }) }, updater,
      running: () => ({ agents, terminals }), close: (how: string) => (closed.push(how), close())
    } as unknown as App, endAtOnce)
    quitting.listen()
    return { quitting, closed, endAtOnce, show, updater, quit: () => system.app.quit() }
  }
  const ends = () => vi.waitFor(() => expect(system.ended).toBe(1))

  it('ends at once when nothing runs, the new version as the last thing', async () => {
    const { quitting, closed, quit } = setup()
    quit()
    await ends()
    expect(quitting.question).toBeNull()
    expect(closed).toEqual(['stop', 'update'])
  })

  it('asks once while something runs, stays when the user says so, and does not start the update then', async () => {
    const { quitting, closed, show, updater, quit } = setup({ agents: 2, terminals: 1 })
    quit()
    quit()
    expect(quitting.question).toEqual({ agents: 2, terminals: 1, goOn: false, completely: false })
    expect(show).toHaveBeenCalledTimes(2)
    quitting.answer(null)
    expect(quitting.question).toBeNull()
    expect(updater.stay).toHaveBeenCalledOnce()
    expect(closed).toEqual([])
    quit()
    quitting.answer('stop')
    await ends()
    expect(closed).toEqual(['stop', 'update'])
  })

  it('says that all goes on only when all of it runs in the background core', () => {
    const all = setup({ agents: 1, background: true })
    all.quit()
    expect(all.quitting.question).toMatchObject({ goOn: true })
    system.app.removeAllListeners()
    system.local = 1
    const some = setup({ agents: 1, background: true })
    some.quit()
    expect(some.quitting.question).toMatchObject({ goOn: false })
  })

  it('does not ask who does not want to be asked, but for everything it always does (T9)', async () => {
    const { quitting, closed, quit } = setup({ agents: 1, background: true, asks: false })
    await quitting.request(true)
    expect(quitting.question).toMatchObject({ completely: true })
    quitting.answer(null)
    quit()
    await ends()
    expect(closed[0]).toBe('leave')
  })

  it('asks before it ends everything also for what only the background core runs, or when that does not answer (T9)', async () => {
    const empty = setup()
    await empty.quitting.request(true)
    await ends()
    expect(empty.closed[0]).toBe('completely')
    system.app.removeAllListeners()
    system.kept = [{ exited: false }, { exited: null }]
    const { quitting } = setup()
    await quitting.request(true)
    expect(quitting.question).toMatchObject({ agents: 0, terminals: 0, completely: true })
    system.app.removeAllListeners()
    system.kept = new Promise(() => {})
    const silent = setup()
    const since = performance.now()
    await silent.quitting.request(true)
    expect(silent.quitting.question).toMatchObject({ completely: true })
    expect(performance.now() - since).toBeLessThan(within(1500))
  })

  it('asks with a window of the system when the page is gone', async () => {
    const { quitting, closed, quit } = setup({ agents: 1, crashed: true })
    system.ask.mockResolvedValueOnce({ response: 0 })
    quit()
    await ends()
    expect(system.ask).toHaveBeenCalledOnce()
    expect(quitting.question).toBeNull()
    expect(closed[0]).toBe('stop')
  })

  it.each(['SIGTERM', 'SIGINT', 'SIGHUP'])('ends in order by %s, and asks nobody', async (signal) => {
    const { quitting, closed, quit } = setup({ agents: 1, background: signal === 'SIGHUP' })
    // Also when it asks already.
    if (signal === 'SIGINT') quit()
    signals.emit(signal)
    // Once more, and the user quits, too.
    signals.emit(signal)
    quit()
    await ends()
    expect(system.ask).not.toHaveBeenCalled()
    expect(quitting.isEnding).toBe(true)
    expect(closed).toEqual([signal === 'SIGHUP' ? 'leave' : 'stop', 'update'])
  })

  it('does not wait for a page that the signal ended, too', async () => {
    vi.useFakeTimers()
    const page = { destroy: vi.fn() }
    setup()
    system.windows = [page]
    signals.emit('SIGTERM')
    await vi.advanceTimersByTimeAsync(900)
    expect(page.destroy).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    vi.useRealTimers()
    expect(page.destroy).toHaveBeenCalledOnce()
  })

  it('ends after a few seconds whatever hangs', async () => {
    vi.useFakeTimers()
    const { closed, endAtOnce, quit } = setup({ close: () => new Promise(() => {}) })
    quit()
    await vi.advanceTimersByTimeAsync(4900)
    expect(endAtOnce).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    vi.useRealTimers()
    await vi.waitFor(() => expect(endAtOnce).toHaveBeenCalledOnce())
    expect(closed).toEqual(['stop', 'update'])
  })

  it('is not taken apart while a program of it still dies: that would be a crash', async () => {
    const { endAtOnce, quit } = setup({ close: async () => false })
    quit()
    await vi.waitFor(() => expect(endAtOnce).toHaveBeenCalledOnce())
    expect(system.ended).toBe(0)
  })
})

it('names the window by what is on screen, without separators around what is not there', () => {
  const all = { workspace: 'shop', branch: 'main', agent: 'Codex', needs: 2 }
  expect(titleOf('{workspace} · {branch} — {agent}', all)).toBe('shop · main — Codex')
  expect(titleOf('{workspace} · {branch} — {agent}', { ...all, branch: '', agent: '' })).toBe('shop')
  expect(titleOf('{workspace} · {branch} — {agent}', { ...all, branch: '' })).toBe('shop · Codex')
  expect(titleOf('({needs}) {{x}} {workspace}', all)).toBe('(2) {x} shop')
  expect(titleOf('{branch} · {agent}', { ...all, branch: '', agent: '' })).toBe('Cosmo')
})

it('opens the folder a command line names, whichever way it is written', () => {
  const at = folder('work')
  write(path.join(at, 'shop/README.md'))
  write(path.join(home, 'notes/a.md'))
  expect(folderIn(['shop'], at, 0)).toEqual({ folder: path.join(at, 'shop'), wrong: null })
  expect(folderIn(['app.js', '--flag', '.'], path.join(at, 'shop'), 1)).toEqual({ folder: path.join(at, 'shop'), wrong: null })
  expect(folderIn(['~/notes'], at, 0)).toEqual({ folder: path.join(home, 'notes'), wrong: null })
  expect(folderIn(['--flag'], at, 0)).toEqual({ folder: null, wrong: null })
  // A file, or nothing: the user is told what was not found.
  expect(folderIn(['shop/README.md'], at, 0)).toEqual({ folder: null, wrong: 'shop/README.md' })
  expect(folderIn(['shpo'], at, 0)).toEqual({ folder: null, wrong: 'shpo' })
})

it('writes a program with odd characters into a desktop entry as it is', () => {
  expect(desktopEntry(String.raw`/opt/My "Apps"/100%/$co\smo`)).toContain(String.raw`Exec="/opt/My \\"Apps\\"/100%%/\\$co\\\\smo"`)
})
