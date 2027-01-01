import { folder, root } from './util/sandbox'
import { coreProgram } from './util/core_program'
import { ended, endLater, shows, text } from './util/terminal'
import { SH, WINDOWS } from './util/windows'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readInfo } from '../../src/core/ptyd'
import { copyRuntime } from '../../src/core/ptyd/runtime'
import { logPath } from '../../src/core/store/log'
import * as term from '../../src/core/term'
import { processAlive } from '../../src/core/util/process_alive'
import { Theme } from '../../src/core/vt'
import { within } from '../limits'

// The background core as a process of its own, started as the app starts it.
let main: string
let dir: string
beforeAll(async () => void (main = await coreProgram()))
beforeEach(() => {
  dir = folder('c')
  term.setBackgroundDir(dir)
  term.setBackground(true, main)
})
afterEach(async () => {
  const info = readInfo(dir)
  await term.quitCompletely()
  if (info && processAlive(info.pid)) process.kill(info.pid, 'SIGKILL')
})
afterAll(() => term.setBackground(false))

const start = async (key: string, script: string): Promise<term.TermSession> =>
  endLater(await term.spawnKept(key, { kind: 'terminal' }, SH, ['-c', script], root, [], 80, 24, null))

it('is one file: nothing of the app is loaded while it runs, when a newer one may have taken its place', () => {
  expect(fs.readdirSync(path.dirname(main))).toEqual(['ptyd.mjs'])
  const code = fs.readFileSync(main, 'utf8').split('\n').filter((line) => !/^\s*(\*|\/[/*])/.test(line))
  expect(code.filter((line) => /\bimport\(/.test(line))).toEqual([])
})

it('starts with the first session, and sessions go on without the app', async () => {
  expect([term.backgroundAttached(), await term.keptSessions()]).toEqual([false, []])
  const sessions = await Promise.all(['a', 'b', 'c'].map((key) => start(key, `echo up ${key}; read line; echo got $line; sleep 30`)))
  await Promise.all(sessions.map((session, i) => shows(session, `up ${'abc'[i]}`)))
  expect([term.backgroundAttached(), term.liveCount(), term.keptLiveCount(), term.localLiveCount()]).toEqual([true, 3, 3, 0])
  const pid = sessions[0]!.pid()!
  expect([sessions[0]!.isKept(), pid === process.pid, readInfo(dir)!.pid === process.pid]).toEqual([true, false, false])
  // Quitting ends what runs here only.
  await term.killAll()
  // The app is gone; the next one looks for what still runs.
  for (const session of sessions) session.detach()
  term.setBackgroundDir(dir)
  expect(term.backgroundAttached()).toBe(false)
  const kept = await term.keptSessions()
  expect(kept.map(({ key, exited, pid }) => [key, exited, processAlive(pid)]).sort()).toEqual([
    ['a', null, true],
    ['b', null, true],
    ['c', null, true]
  ])
  const again = endLater((await term.attachKept('a'))!)
  await shows(again, 'up a')
  again.input('hello\r')
  await shows(again, 'got hello')
  expect([again.pid(), again.age() >= Date.now() - kept.find((one) => one.key === 'a')!.started - 1]).toEqual([pid, true])
  expect(await term.attachKept('nobody')).toBeNull()
})

it('that is killed takes its sessions along: they are lost, not failed', async () => {
  // On Windows a program that the shell runs would go on, in the folder of the test.
  const session = await start('one', 'echo up; read line')
  await shows(session, 'up')
  process.kill(readInfo(dir)!.pid, 'SIGKILL')
  await ended(session)
  expect([session.lost(), session.tryWait(), text(session), term.liveCount(), term.backgroundAttached()]).toEqual([true, false, 'up', 0, false])
  // The next session gets a new one.
  const next = await start('one', 'echo again')
  await ended(next)
  expect([next.isKept(), next.lost(), text(next)]).toEqual([true, false, 'again'])
})

// Nothing on Windows stops a program for a while.
it.skipIf(WINDOWS)('that hangs holds nobody up', async () => {
  const session = await start('one', 'echo up; sleep 30')
  await shows(session, 'up')
  const { pid } = readInfo(dir)!
  process.kill(pid, 'SIGSTOP')
  const from = performance.now()
  term.setTheme(Theme.light())
  session.input('x'.repeat(1_000_000))
  expect(performance.now() - from).toBeLessThan(within(200))
  expect(session.with((vt) => vt.theme().bg)).toBe(Theme.light().bg)
  term.setTheme(Theme.dark())
  await term.quitCompletely()
  expect(performance.now() - from).toBeLessThan(within(2_000))
})

describe('when it cannot be had', () => {
  it('sessions run in the app', async () => {
    fs.writeFileSync(path.join(root, 'broken.mjs'), 'throw new Error("no luck")')
    term.setBackground(true, path.join(root, 'broken.mjs'))
    const session = await start('one', 'echo here')
    await ended(session)
    expect([session.isKept(), text(session)]).toEqual([false, 'here'])
    expect(fs.readFileSync(logPath(), 'utf8')).toMatch(/background core: the background core did not start: [^]*no luck[^]*\(sessions run in the app\)/)
    // It is not tried again for each one.
    fs.rmSync(path.join(root, 'broken.mjs'))
    fs.writeFileSync(logPath(), '')
    await ended(await start('two', 'true'))
    expect(fs.readFileSync(logPath(), 'utf8')).toBe('')
  })

  it('or is off, too', async () => {
    term.setBackground(false)
    const session = await start('one', 'echo here')
    await ended(session)
    expect([session.isKept(), readInfo(dir)]).toEqual([false, null])
  })

  it('a program that cannot start says so at once', async () => {
    await expect(term.spawnKept('x', {}, 'no-such-agent', [], root, [], 80, 24, null)).rejects.toThrow('no-such-agent')
    expect(readInfo(dir)).toBeNull()
  })
})

it('of an older Cosmo makes way when nothing runs in it', async () => {
  const session = await start('one', 'echo up; read line')
  await shows(session, 'up')
  const old = readInfo(dir)!
  const file = path.join(dir, 'ptyd.json')
  fs.writeFileSync(file, JSON.stringify({ ...old, version: '0.0.1' }))
  term.setBackgroundDir(dir)
  const other = await start('two', 'read line')
  expect(readInfo(dir)!.pid, 'an agent runs in it').toBe(old.pid)
  other.forget()
  const again = endLater((await term.attachKept('one'))!)
  again.input('\r')
  await ended(again)
  term.setBackgroundDir(dir)
  await start('three', 'read line')
  expect(readInfo(dir)!.pid).not.toBe(old.pid)
  await vi.waitUntil(() => !processAlive(old.pid))
})

it('runs from a copy of the app', async () => {
  const bin = folder('bin')
  fs.mkdirSync(path.join(bin, 'older'))
  const app = path.resolve(path.dirname(main), '../..')
  fs.writeFileSync(path.join(app, 'package.json'), '{"type":"module"}')
  const copy = await copyRuntime(process.execPath, main, bin)
  expect(copy.main).toBe(path.join(path.dirname(copy.program), 'app/out/main/ptyd.mjs'))
  expect(await copyRuntime(process.execPath, main, bin), 'copied once').toEqual(copy)
  await vi.waitUntil(() => fs.readdirSync(bin).length === 1)
  term.setBackground(true, copy.main)
  const session = await start('one', 'echo up')
  await ended(session)
  expect([session.isKept(), text(session)]).toEqual([true, 'up'])
})
