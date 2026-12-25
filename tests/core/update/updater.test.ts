import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { folder } from '../util/sandbox'
import type { UpdatePrefs } from '../../../src/shared/prefs'
import { updateFile } from '../../../src/core/update/files'
import type { Install } from '../../../src/core/update/install'
import { currentNotes, notesSeen, unseenNotes } from '../../../src/core/update/notes'
import { nextCheckIn, Updater, type Notice } from '../../../src/core/update/updater'
import { VERSION } from '../../../src/core/version'
import { writeJson } from '../../../src/core/store'
import { installed, key, opened, pack, ReleaseServer, versionIn, writeCopy } from './fixtures'

const MANIFEST = '/releases/latest/download/latest.json'
let server: ReleaseServer
let install: Install & { root: string }
let prefs: UpdatePrefs
let notices: Notice[]
let updaters: Updater[] = []
let timers: MockInstance<typeof setTimeout>

beforeAll(async () => void (server = await ReleaseServer.start()))
afterAll(() => server.stop())
beforeEach(() => {
  server.files.clear()
  server.asked.length = 0
  install = installed()
  prefs = { mode: 'check', channel: 'stable', delay_days: 0 }
  notices = []
  timers = vi.spyOn(globalThis, 'setTimeout')
  for (const file of [updateFile(''), opened]) fs.rmSync(file, { recursive: true, force: true })
})
afterEach(async () => {
  // They end without applying anything: their timers go.
  prefs.mode = 'off'
  for (const updater of updaters.splice(0)) await updater.quit()
  vi.restoreAllMocks()
})

function make(on: Install = install, keys = () => [key.publicKey]): Updater {
  const updater = new Updater({ prefs: () => prefs, skipDelay: (version) => (prefs = { ...prefs, skip_delay_for: version }) }, on, keys)
  updater.on('notice', (notice) => notices.push(notice))
  updaters.push(updater)
  return updater
}
const publish = (version = '9.0.0', more = {}): unknown => server.stable({ version, ...more }, pack(writeCopy(path.join(folder('build'), `cosmo-${version}`), version)))
/** The seconds of the timer that was set last for a check; the network's own timers are shorter. */
const nextCheck = (): number => timers.mock.calls.map(([, ms]) => ms! / 1000).filter((secs) => secs >= 10).at(-1)!
const settled = (updater: Updater, ...kinds: string[]): Promise<void> => vi.waitFor(() => expect(kinds).toContain(updater.phase.kind), { timeout: 10_000, interval: 10 })

describe('in the background', () => {
  it('a new version is told of once; asked for, always', async () => {
    publish()
    const updater = make()
    await updater.check(false)
    await updater.check(false)
    expect([updater.phase.kind, updater.offer?.version, notices]).toEqual(['available', '9.0.0', [{ kind: 'available', version: '9.0.0' }]])
    await updater.check(true)
    expect(notices).toHaveLength(2)
  })

  it('in auto it is downloaded and staged, with its notes', async () => {
    prefs.mode = 'auto'
    publish('9.0.0', { notes: '# News' })
    const updater = make()
    await updater.check(false)
    await settled(updater, 'ready')
    expect([updater.ready?.version, notices]).toEqual(['9.0.0', [{ kind: 'ready', version: '9.0.0' }]])
    expect(JSON.parse(fs.readFileSync(path.join(process.env.COSMO_CONFIG_DIR!, 'release-notes.json'), 'utf8'))).toEqual({ version: '9.0.0', notes: '# News', show_on_startup: true })
  })

  it('a failure is not shown, but a refused version is', async () => {
    const updater = make()
    await updater.start()
    await updater.check(false)
    expect([updater.phase, notices]).toEqual([{ kind: 'idle' }, []])
    publish('9.0.0', { signed: null })
    await updater.check(false)
    expect(updater.phase).toMatchObject({ kind: 'failed', error: expect.stringContaining('was refused') })
  })
})

describe('the user looks for updates', () => {
  it('and always hears what came of it', async () => {
    const updater = make()
    await updater.check(true)
    expect(updater.phase).toMatchObject({ kind: 'failed', error: expect.stringContaining('HTTP 404') })
    publish(VERSION)
    await updater.check(true)
    expect(updater.phase.kind).toBe('up_to_date')
    expect(notices.map((n) => n.kind)).toEqual(['check_failed', 'up_to_date'])
  })

  it('also when one in the background goes on already', async () => {
    publish(VERSION)
    const updater = make()
    const background = updater.check(false)
    await updater.check(true)
    await background
    expect(notices).toEqual([{ kind: 'up_to_date' }])
    expect(server.asked).toHaveLength(1)
  })

  it('again after one that could not even begin', async () => {
    publish(VERSION)
    const keys = vi.fn(() => [key.publicKey]).mockImplementationOnce(() => {
      throw new Error('line 2: not a key')
    })
    const updater = make(install, keys)
    await updater.check(true)
    await updater.check(true)
    expect(notices).toEqual([{ kind: 'check_failed', error: 'line 2: not a key' }, { kind: 'up_to_date' }])
  })

  it('which never downloads by itself', async () => {
    prefs.mode = 'auto'
    publish()
    const updater = make()
    await updater.check(true)
    expect(updater.phase.kind).toBe('available')
    await updater.download()
    expect(updater.phase.kind).toBe('ready')
  })

  it('a version held back can be had now', async () => {
    prefs.delay_days = 7
    publish('9.0.0', { published: new Date().toISOString() })
    const updater = make()
    await updater.check(false)
    expect([updater.phase.kind, notices]).toEqual(['held', []])
    await updater.skipDelay()
    expect([updater.phase.kind, prefs.skip_delay_for]).toEqual(['available', '9.0.0'])
  })

  it('an install it cannot replace is sent to the page', async () => {
    publish()
    const updater = make({ kind: 'manual' })
    expect(updater.page()).toBe(`${server.url}/releases/tag/v${VERSION}`)
    await updater.check(true)
    await updater.download()
    expect([updater.phase.kind, updater.page(), await updater.wantRestart()]).toEqual(['manual', `${server.url}/releases/tag/v9.0.0`, false])
  })
})

describe('the next check', () => {
  it('comes after an hour, and after a failure in 1, 2, 4 … 30 minutes', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 60].map(nextCheckIn)).toEqual([3600, 60, 120, 240, 480, 960, 1800, 1800])
  })

  it('is set by what became of the last one', async () => {
    const updater = make()
    await updater.start()
    expect(nextCheck()).toBe(10)
    await updater.check(false)
    expect(nextCheck()).toBe(60)
    await updater.check(false)
    expect(nextCheck()).toBe(120)
    publish(VERSION)
    await updater.check(false)
    expect(nextCheck()).toBe(3600)
  })

  it('does not come while checks are off, and at once with other settings', async () => {
    prefs.mode = 'off'
    const updater = make()
    await updater.start()
    expect(timers.mock.calls.filter(([, ms]) => ms === 10_000)).toEqual([])
    publish()
    prefs.mode = 'check'
    updater.prefsChanged()
    await settled(updater, 'available')
  })

  it('asks again when the settings changed while it was looking', async () => {
    publish()
    server.release('/v9.1.0-beta.1', { version: '9.1.0-beta.1' })
    server.list([{ tag: 'v9.1.0-beta.1' }])
    const manifest = server.files.get(MANIFEST) as string
    const updater = make()
    server.files.set(MANIFEST, (res) => {
      prefs = { ...prefs, channel: 'preview' }
      updater.prefsChanged()
      res.end(manifest)
    })
    await updater.check(false)
    expect([updater.offer?.version, notices.length]).toEqual(['9.1.0-beta.1', 1])
  })
})

describe('at quit', () => {
  const staged = async (mode: UpdatePrefs['mode'] = 'check'): Promise<Updater> => {
    prefs.mode = mode
    publish()
    const updater = make()
    await updater.check(true)
    await updater.download()
    return updater
  }

  // On Windows the new version goes in after this process ended (`replace`, see `apply.test.ts`).
  const afterwards = [['check', 'old'], ['auto', '9.0.0']] as const
  it.each(process.platform === 'win32' ? afterwards.slice(0, 1) : afterwards)('with the setting %s, version %s is there afterwards', async (mode, version) => {
    const updater = await staged(mode)
    await updater.quit()
    await updater.quit()
    expect(versionIn(install.root)).toBe(version)
    expect(fs.existsSync(opened)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('the version goes in and opens when the user asked to restart', async () => {
    const updater = await staged()
    expect(await updater.wantRestart()).toBe(true)
    await updater.quit()
    expect(versionIn(install.root)).toBe('9.0.0')
    await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(opened, 'utf8')).version).toBe('9.0.0'), { timeout: 20_000 })
  })

  it('nothing goes in when the user stayed after all', async () => {
    const updater = await staged()
    await updater.wantRestart()
    updater.stay()
    await updater.quit()
    expect(versionIn(install.root)).toBe('old')
  })

  it('a restart is not begun for a version that is gone', async () => {
    const updater = await staged()
    fs.rmSync(`${install.root}.new`, { recursive: true })
    expect([await updater.wantRestart(), updater.phase.kind, updater.ready]).toEqual([false, 'available', null])
  })

  it('a download is broken off, and nothing goes in: not even what was staged before', async () => {
    const updater = await staged('auto')
    publish('9.1.0')
    await updater.check(true)
    let begun = (): void => {}
    const downloading = new Promise<void>((done) => (begun = done))
    server.files.set('/files/cosmo-9.1.0', (res) => {
      res.write('some')
      begun()
    })
    const download = updater.download()
    await downloading
    expect(await updater.wantRestart()).toBe(false)
    await updater.quit()
    await download
    expect(versionIn(install.root)).toBe('old')
    expect(notices.map((n) => n.kind)).not.toContain('download_failed')
    // It is still there for the next time.
    const next = make()
    await next.start()
    expect([next.phase.kind, next.ready?.version]).toEqual(['ready', '9.0.0'])
  })
})

describe('at start', () => {
  it('it says that the last update did not go in, until a new one is there', async () => {
    writeJson(updateFile('applying.json'), { version: '8.0.0' })
    fs.writeFileSync(updateFile('apply-error.txt'), 'the disk was full')
    publish()
    const updater = make()
    await updater.start()
    expect([updater.not_applied, notices]).toEqual([{ version: '8.0.0', error: 'the disk was full' }, [{ kind: 'apply_failed', version: '8.0.0', error: 'the disk was full' }]])
    await updater.check(false)
    expect(updater.not_applied).not.toBeNull()
    await updater.download()
    expect([updater.phase.kind, updater.not_applied]).toEqual(['ready', null])
  })

  it('a staged version stays on offer, also when a check fails', async () => {
    publish()
    const first = make()
    await first.check(true)
    await first.download()
    const updater = make()
    await updater.start()
    server.files.clear()
    await updater.check(true)
    expect([updater.phase.kind, notices.at(-1)?.kind]).toEqual(['ready', 'check_failed'])
  })

  it.each([['1', 'unavailable'], ['true', 'unavailable'], ['0', 'idle'], ['', 'idle']])('COSMO_NO_UPDATE=%s: %s', async (value, kind) => {
    process.env.COSMO_NO_UPDATE = value
    const updater = make()
    delete process.env.COSMO_NO_UPDATE
    await updater.start()
    await updater.check(true)
    expect(updater.phase.kind).toBe(kind === 'idle' ? 'failed' : kind)
  })

  it('a build that is not packaged looks for nothing, unless it is given a server', () => {
    expect(make({ kind: 'manual' }).phase.kind).toBe('idle')
    const url = process.env.COSMO_RELEASES_URL
    delete process.env.COSMO_RELEASES_URL
    expect(make({ kind: 'manual' }).phase.kind).toBe('unavailable')
    process.env.COSMO_RELEASES_URL = url
  })
})

describe('the notes of a version', () => {
  const file = (): string => path.join(process.env.COSMO_CONFIG_DIR!, 'release-notes.json')
  const save = (version: string): void => writeJson(file(), { version, notes: '# News', show_on_startup: true })

  it('are shown once, and can be read again', () => {
    save(VERSION)
    expect(unseenNotes()).toBe('# News')
    notesSeen()
    expect([unseenNotes(), currentNotes()]).toEqual([null, '# News'])
  })

  it('of another version are not shown', () => {
    save('9.0.0')
    expect([unseenNotes(), currentNotes()]).toEqual([null, null])
  })
})
