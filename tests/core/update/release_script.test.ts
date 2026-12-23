import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { folder, read, write } from '../util/sandbox'
import { check, parseManifest } from '../../../src/core/update/releases'
import { parseKeys } from '../../../src/core/update/signature'
import { ReleaseServer } from './fixtures'

const script = path.resolve('scripts/release-manifest.mjs')
const AT = '/releases/latest/download'
let server: ReleaseServer
/** A project, and the folder with its packages. */
let project: string
let dist: string
beforeAll(async () => void (server = await ReleaseServer.start()))
afterAll(() => server.stop())
beforeEach(() => {
  project = folder('project')
  dist = path.join(project, 'dist')
  write(path.join(project, 'package.json'), JSON.stringify({ productName: 'Cosmo', version: '9.0.0' }))
  write(path.join(project, 'resources/update-key.pub'), '# keys\n')
  packages('mac-arm64.dmg', 'mac-arm64.tar.gz', 'win-x64.exe', 'win-x64.tar.gz', 'linux-x64.tar.gz', 'linux-x86_64.AppImage', 'linux-amd64.deb')
})

const packages = (...names: string[]): void => names.forEach((name) => write(path.join(dist, `Cosmo-9.0.0-${name}`), name))
function run(args: string[], secret = ''): string {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd: project, encoding: 'utf8', env: { ...process.env, COSMO_UPDATE_SIGNING_KEY: secret } })
  if (status !== 0) throw new Error(stderr)
  return stdout.trim()
}
const make = (secret?: string, ...notes: string[]): string => run(['make', dist, `${server.url}${AT}/`, ...notes], secret)
/** A new key: its secret file's text; the app knows its public half. */
function newKey(name: string): string {
  const line = run(['keygen', name])
  fs.appendFileSync(path.join(project, 'resources/update-key.pub'), `${line} ${name}\n`)
  return read(path.join(project, name))
}

describe('a release', () => {
  it('lists the packages of every platform, but never the Windows setup', () => {
    expect(make()).toBe('6 packages of 9.0.0, NOT signed: resources/update-key.pub has no key')
    const { downloads } = parseManifest(read(path.join(dist, 'latest.json')))
    expect(downloads.map((d) => `${d.platform} ${d.kind}`).sort()).toEqual([
      'linux-x86_64 appimage', 'linux-x86_64 archive', 'linux-x86_64 deb', 'macos-aarch64 archive', 'macos-aarch64 dmg', 'windows-x86_64 archive'
    ])
    const sums = read(path.join(dist, 'SHA256SUMS')).trim().split('\n').map((line) => line.split('  ')[1])
    expect(sums).toContain('Cosmo-9.0.0-win-x64.exe')
    expect(sums).toContain('latest.json')
    expect(fs.existsSync(path.join(dist, 'latest.json.sig'))).toBe(false)
  })

  it('is taken by the app, whichever of its keys that knows', async () => {
    const secrets = newKey('old.key') + newKey('new.key')
    write(path.join(project, 'notes.md'), '# What is new\n')
    expect(make(secrets, 'notes.md')).toBe('6 packages of 9.0.0, signed')
    for (const name of ['latest.json', 'latest.json.sig']) server.files.set(`${AT}/${name}`, fs.readFileSync(path.join(dist, name)))
    const keys = parseKeys(read(path.join(project, 'resources/update-key.pub')))
    expect(keys).toHaveLength(2)
    for (const one of keys) {
      expect(await check({ mode: 'check', channel: 'stable', delay_days: 0 }, 0, [one])).toMatchObject({ kind: 'available', offer: { version: '9.0.0', notes: '# What is new' } })
    }
  })

  it('is not made without the key the app asks for', () => {
    newKey('ours.key')
    expect(() => make()).toThrow('COSMO_UPDATE_SIGNING_KEY is not set')
    expect(() => make('f'.repeat(64))).toThrow('none of the keys')
    expect(() => make('secret')).toThrow('a line that is no key')
    expect(fs.existsSync(path.join(dist, 'latest.json'))).toBe(false)
  })

  it('is not made of a platform without an archive, or with files of another version', () => {
    packages('mac-x64.dmg')
    expect(() => make()).toThrow('no .tar.gz for macos-x86_64')
    write(path.join(dist, 'Cosmo-8.0.0-linux-x64.tar.gz'), 'old')
    expect(() => make()).toThrow('Cosmo-8.0.0-linux-x64.tar.gz is not of version 9.0.0')
  })

  it('never writes over a key', () => {
    newKey('ours.key')
    expect(() => newKey('ours.key')).toThrow('EEXIST')
    if (process.platform !== 'win32') expect(fs.statSync(path.join(project, 'ours.key')).mode & 0o777).toBe(0o600)
  })
})
