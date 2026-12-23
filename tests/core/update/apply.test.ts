import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'vite'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { folder, readJson, write } from '../util/sandbox'
import * as home from '../../../src/core/home'
import { apply, open, takeApplied, waitForPrevious, type Replace } from '../../../src/core/update/apply'
import { updateFile } from '../../../src/core/update/files'
import type { Installed } from '../../../src/core/update/install'
import { ready, type Ready } from '../../../src/core/update/stage'
import { swap } from '../../../src/core/update/swap'
import { writeJson } from '../../../src/core/store'
import { installed, opened, versionIn, writeCopy } from './fixtures'

const WINDOWS = process.platform === 'win32'
let install: Installed
let staged: Ready
beforeEach(() => {
  fs.rmSync(updateFile(''), { recursive: true, force: true })
  fs.rmSync(opened, { force: true })
  install = installed()
  staged = { version: '9.0.0', install: install.root, staged: writeCopy(`${install.root}.new`, '9.0.0') }
  writeJson(updateFile('ready.json'), staged)
})

const children: ChildProcess[] = []
afterEach(() => void children.splice(0).forEach((child) => child.kill()))
/** A program that runs until it is stopped. */
function running(): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  children.push(child)
  return child
}
/** What the app that was opened wrote down. */
const wasOpened = (): Promise<{ version: string; args: string[]; env: Record<string, string> }> => vi.waitFor(() => readJson(opened), { timeout: 20_000, interval: 50 })
const beside = (): string[] => fs.readdirSync(path.dirname(install.root)).sort()

describe('the swap', () => {
  it('puts the new version in place and keeps the old one aside', async () => {
    await swap(install.root, staged.staged)
    expect([versionIn(install.root), versionIn(`${install.root}.old`), beside()]).toEqual(['9.0.0', 'old', ['cosmo', 'cosmo.old']])
  })

  it('brings the old version back when the new one cannot go in', async () => {
    const rename = fs.promises.rename
    const spy = vi.spyOn(fs.promises, 'rename').mockImplementation((from, to) => (from === staged.staged ? Promise.reject(new Error('disk trouble')) : rename(from, to)))
    await expect(swap(install.root, staged.staged)).rejects.toThrow(`the new version could not take the place of ${install.root}: disk trouble`)
    spy.mockRestore()
    expect([versionIn(install.root), versionIn(staged.staged), beside()]).toEqual(['old', '9.0.0', ['cosmo', 'cosmo.new']])
  })

  it('changes nothing when the old version is in use, and tries for a while', async () => {
    const spy = vi.spyOn(fs.promises, 'rename').mockRejectedValue(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    await expect(swap(install.root, staged.staged, 500)).rejects.toThrow('could not be moved aside: ')
    expect(spy.mock.calls.length).toBeGreaterThan(2)
    spy.mockRestore()
    expect([versionIn(install.root), beside()]).toEqual(['old', ['cosmo', 'cosmo.new']])
  })

  it('of an AppImage is one rename', async () => {
    const root = write(path.join(folder('apps'), 'Cosmo.AppImage'), 'old')
    const next = write(`${root}.new`, 'new')
    await swap(root, next)
    expect(fs.readdirSync(path.dirname(root))).toEqual(['Cosmo.AppImage'])
    expect(fs.readFileSync(root, 'utf8')).toBe('new')
  })
})

describe.skipIf(WINDOWS)('at quit', () => {
  it('the staged version goes in; without a wish to restart nothing is opened', async () => {
    await apply(staged, install, false)
    expect([versionIn(install.root), ready(install)]).toEqual(['9.0.0', null])
    expect(readJson(updateFile('applying.json'))).toEqual({ version: '9.0.0' })
    expect(fs.existsSync(opened)).toBe(false)
  })

  it('the new version is opened, told which process it follows', async () => {
    await apply(staged, install, true)
    expect(await wasOpened()).toMatchObject({ version: '9.0.0', args: [], env: { COSMO_UPDATE_AFTER: String(process.pid) } })
  })

  it('the old one opens again when it failed, and the next start says why, once', async () => {
    fs.rmSync(staged.staged, { recursive: true })
    await apply(staged, install, true)
    expect((await wasOpened()).version).toBe('old')
    const told = await takeApplied()
    expect(told).toMatchObject({ version: '9.0.0' })
    expect(told!.error).toBe(`${staged.staged} is gone`)
    expect(await takeApplied()).toBeNull()
  })
})

describe('the next start', () => {
  it('says nothing when the version is here', async () => {
    writeJson(updateFile('applying.json'), { version: '0.0.1' })
    expect(await takeApplied()).toBeNull()
  })

  it('also tells of an update that ended without a word', async () => {
    writeJson(updateFile('applying.json'), { version: '9.0.0' })
    expect(await takeApplied()).toEqual({ version: '9.0.0', error: '' })
  })

  it.each(['variable', 'argument'])('waits until the version before has ended (%s)', async (how) => {
    const before = running()
    if (how === 'variable') process.env.COSMO_UPDATE_AFTER = String(before.pid)
    else process.argv.push(`--after=${before.pid}`)
    let went = false
    const waited = waitForPrevious().then(() => (went = true))
    await new Promise((done) => setTimeout(done, 200))
    expect(went).toBe(false)
    expect(process.env.COSMO_UPDATE_AFTER).toBeUndefined()
    before.kill()
    await waited
    if (how === 'argument') process.argv.pop()
  })

  it('does not wait when nobody opened it that way', async () => {
    await waitForPrevious()
  })

  it('a program that is gone is no reason to stop', async () => {
    await expect(open(path.join(home.dir(), 'gone'))).resolves.toBeUndefined()
  })
})

describe.skipIf(WINDOWS)('on Windows', () => {
  let script = ''
  beforeAll(async () => {
    const outDir = folder('built')
    await build({ configFile: false, logLevel: 'silent', build: { ssr: 'src/core/update/replace.ts', outDir, target: 'node24', rollupOptions: { output: { format: 'es', entryFileNames: 'replace.mjs' } } } })
    script = path.join(outDir, 'replace.mjs')
  })

  const replaceAfter = (pid: number, more: Partial<Replace> = {}): Promise<number | null> => {
    const job: Replace = { ...staged, program: install.program, pid, reopen: true, ...more }
    const child = spawn(process.execPath, [script, JSON.stringify(job)], { stdio: 'inherit' })
    children.push(child)
    return new Promise((done) => child.on('exit', done))
  }

  it('the staged copy is started to do it, outside the install', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    await apply(staged, install, true)
    vi.restoreAllMocks()
    const { version, args, env } = await wasOpened()
    expect([version, env.ELECTRON_RUN_AS_NODE, args[0]]).toEqual(['9.0.0', '1', path.join(staged.staged, 'resources/app.asar/out/main/replace.js')])
    expect(JSON.parse(args[1]!)).toEqual({ ...staged, program: install.program, pid: process.pid, reopen: true })
    expect(versionIn(install.root)).toBe('old')
  })

  it('it waits for the old version to end, then takes its place and opens it', async () => {
    const before = running()
    const done = replaceAfter(before.pid!)
    await new Promise((next) => setTimeout(next, 500))
    expect([versionIn(install.root), beside()]).toEqual(['old', ['cosmo', 'cosmo.new']])
    before.kill()
    expect(await done).toBe(0)
    expect([versionIn(install.root), versionIn(staged.staged), ready(install)]).toEqual(['9.0.0', '9.0.0', null])
    expect((await wasOpened()).version).toBe('9.0.0')
  })

  it('it leaves the old version in place, and says why, when it cannot', async () => {
    const gone = `${install.root}-moved`
    expect(await replaceAfter(0, { install: gone })).toBe(0)
    expect([versionIn(install.root), (await wasOpened()).version]).toEqual(['old', 'old'])
    writeJson(updateFile('applying.json'), { version: '9.0.0' })
    expect((await takeApplied())!.error).toContain(`${gone} could not be moved aside: `)
  })
})
