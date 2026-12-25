import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { folder, readJson, write } from '../util/sandbox'
import { updateFile } from '../../../src/core/update/files'
import type { Installed } from '../../../src/core/update/install'
import { check, type Offer } from '../../../src/core/update/releases'
import { cleanUp, ready, stage, teamOf } from '../../../src/core/update/stage'
import { installed, key, pack, ReleaseServer, versionIn, writeCopy, type Published } from './fixtures'

let server: ReleaseServer
let install: Installed
beforeAll(async () => void (server = await ReleaseServer.start()))
afterAll(() => server.stop())
beforeEach(() => {
  server.files.clear()
  install = installed()
  fs.rmSync(updateFile(''), { recursive: true, force: true })
})

/** Put a release on the server and find it. */
async function offer(body: Buffer, what: Partial<Published> = {}): Promise<Offer> {
  server.stable({ version: '9.0.0', ...what }, body)
  const found = await check({ mode: 'check', channel: 'stable', delay_days: 0 }, 0, [key.publicKey])
  if (found.kind !== 'available') throw new Error(found.kind)
  return found.offer
}
const newCopy = (version = '9.0.0'): string => writeCopy(path.join(folder('build'), `Cosmo-${version}-linux-x64`), version)
const never = (): AbortSignal => new AbortController().signal
const put = (found: Offer, signal = never(), progress = (_: number): void => {}) => stage(found, install, { signal, progress })
/** What lies beside the install. */
const beside = (): string[] => fs.readdirSync(path.dirname(install.root)).sort()

describe('a new version', () => {
  it('waits beside the install, which is not touched', async () => {
    const parts: number[] = []
    const found = await put(await offer(pack(newCopy())), never(), (part) => parts.push(part))
    expect(found).toEqual({ version: '9.0.0', install: install.root, staged: `${install.root}.new` })
    expect([versionIn(install.root), versionIn(found!.staged), beside()]).toEqual(['old', '9.0.0', ['cosmo', 'cosmo.new']])
    expect(parts.at(-1)).toBe(1)
    expect(ready(install)).toEqual(found)
    expect(readJson(updateFile('ready.json'))).toEqual(found)
    if (process.platform !== 'win32') expect(fs.statSync(path.join(found!.staged, 'cosmo')).mode & 0o111).toBe(0o111)
  })

  it('takes the place of one that was staged before', async () => {
    await put(await offer(pack(newCopy('9.0.0'))))
    const found = await put(await offer(pack(newCopy('9.1.0')), { version: '9.1.0' }))
    expect([versionIn(found!.staged), ready(install)?.version, beside()]).toEqual(['9.1.0', '9.1.0', ['cosmo', 'cosmo.new']])
  })

  // For Linux; a file of Windows has no right to run that it could be given.
  it.skipIf(process.platform === 'win32')('as an AppImage is one file, made a program', async () => {
    const root = write(path.join(folder('apps'), 'Cosmo.AppImage'), 'old')
    install = { kind: 'appimage', root, program: root }
    const found = await put(await offer(Buffer.from('image'), { kind: 'appimage' }))
    expect(fs.readFileSync(found!.staged, 'utf8')).toBe('image')
    expect(fs.statSync(found!.staged).mode & 0o777).toBe(0o755)
    expect(ready(install)).toEqual(found)
  })

  it('without a package for this install is not staged', async () => {
    expect(await put(await offer(Buffer.from('x'), { kind: 'dmg' }))).toBeNull()
  })
})

function without(name: string): string {
  const copy = newCopy()
  fs.rmSync(path.join(copy, name), { recursive: true })
  return copy
}

describe('a download that cannot be used leaves nothing behind', () => {
  const wrong = { sha256: '0'.repeat(64) }
  it.each<[string, () => Promise<Offer>, string]>([
    ['another file than the manifest names', () => offer(pack(newCopy()), { download: wrong }), 'the download is damaged (checksum mismatch)'],
    ['longer than announced', () => offer(Buffer.from('package'), { download: { size: 3 } }), 'the download is damaged'],
    ['shorter than announced', () => offer(Buffer.from('package'), { download: { size: 30 } }), 'the download is damaged'],
    ['no archive', () => offer(Buffer.from('package')), 'unpacking the update: '],
    ['an archive without the program', () => offer(pack(without('cosmo'))), 'the download has no cosmo'],
    ["an archive without the app's code", () => offer(pack(without('resources'))), 'the download has no resources/app.asar'],
    ['an archive of loose files', () => offer(pack(newCopy(), 'cosmo', 'resources')), 'the download is not one folder']
  ])('%s', async (_, release, why) => {
    await expect(put(await release())).rejects.toThrow(why)
    expect([versionIn(install.root), beside(), ready(install)]).toEqual(['old', ['cosmo'], null])
  })

  it('that is not on the server', async () => {
    const found = await offer(Buffer.from('x'))
    server.files.delete('/files/cosmo-9.0.0')
    await expect(put(found)).rejects.toThrow('/files/cosmo-9.0.0: HTTP 404')
  })

  it('and what was staged before stays', async () => {
    const before = await put(await offer(pack(newCopy())))
    await expect(put(await offer(Buffer.from('bad'), { version: '9.1.0', download: wrong }))).rejects.toThrow('damaged')
    expect([ready(install), versionIn(before!.staged)]).toEqual([before, '9.0.0'])
  })

  it('that is broken off', async () => {
    const found = await offer(pack(newCopy()))
    server.files.set('/files/cosmo-9.0.0', (res) => void res.write('some'))
    const stop = new AbortController()
    await expect(put(found, stop.signal, () => stop.abort())).rejects.toThrow('aborted')
    expect(beside()).toEqual(['cosmo'])
  })
})

describe('the staged version', () => {
  it('counts only while it is whole and for this install', async () => {
    const found = await put(await offer(pack(newCopy())))
    expect(ready({ ...install, root: '/elsewhere' })).toBeNull()
    fs.rmSync(path.join(found!.staged, 'resources', 'app.asar'))
    expect(ready(install)).toBeNull()
  })

  it('outlives the clean-up, the leftovers do not', async () => {
    const found = await put(await offer(pack(newCopy())))
    for (const suffix of ['.old', '.download', '.part']) write(path.join(install.root + suffix, 'file'))
    await cleanUp(install)
    expect([beside(), ready(install)]).toEqual([['cosmo', 'cosmo.new'], found])
    fs.rmSync(updateFile('ready.json'))
    await cleanUp(install)
    expect(beside()).toEqual(['cosmo'])
    expect(fs.existsSync(updateFile(''))).toBe(false)
  })
})

describe('a macOS app', () => {
  it('names the team that signed it', () => {
    expect(teamOf('Identifier=dev.cosmo\nTeamIdentifier=AB12CD34EF\nSealed Resources')).toBe('AB12CD34EF')
    expect(teamOf('Signature=adhoc\nTeamIdentifier=not set\n')).toBeNull()
    expect(teamOf('Cosmo.app: code object is not signed at all')).toBeNull()
  })

  it.runIf(process.platform === 'darwin')('must be intact', async () => {
    const app = (dir: string): string => {
      const bundle = path.join(dir, 'Cosmo.app')
      write(path.join(bundle, 'Contents/Info.plist'), '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Cosmo</string><key>CFBundleIdentifier</key><string>test.cosmo</string></dict></plist>')
      write(path.join(bundle, 'Contents/Resources/app.asar'), 'code')
      write(path.join(bundle, 'Contents/MacOS/Cosmo'))
      fs.copyFileSync('/usr/bin/true', path.join(bundle, 'Contents/MacOS/Cosmo'))
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bundle], { stdio: 'ignore' })
      return bundle
    }
    const root = app(folder('apps'))
    install = { kind: 'archive', root, program: path.join(root, 'Contents/MacOS/Cosmo') }
    const build = app(folder('build'))
    expect(await put(await offer(pack(build)))).toMatchObject({ staged: `${root}.new` })
    write(path.join(build, 'Contents/Resources/app.asar'), 'changed')
    await expect(put(await offer(pack(build)))).rejects.toThrow('the downloaded Cosmo.app is not intact: ')
  })
})
