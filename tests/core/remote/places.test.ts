import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { bin, folder, program, write } from '../util/sandbox'
import { agentCommand, badgeOf, MachineStore, placeOf, shellCommand, standIn, standInBase, type Machine } from '../../../src/core/remote'
import * as forwards from '../../../src/core/remote/forwards'
import { decode, execArgv, readDistros, shellArgv, splitUnc, unc } from '../../../src/core/remote/wsl'

const store = MachineStore.user()
let box: Machine
beforeAll(() => {
  program('ssh', 'setInterval(() => {}, 1000)')
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  box = store.addSsh('dev@build:2222', 'build', [])
})

describe('a stand-in', () => {
  it('is one folder for each folder there', () => {
    for (const bad of ['srv/app', '  ']) expect(() => standIn(box, bad)).toThrow('build')
    const root = standIn(box, '/srv/web app/')
    expect(root).toBe(path.join(standInBase(), box.id, 'web app'))
    expect(standIn(box, '/srv/web app')).toBe(root)
    expect(path.basename(standIn(box, '/opt/web app'))).toBe('web app-2')
    expect(path.basename(standIn(box, '~'))).toBe('home')
    expect(path.basename(standIn(box, '/srv/a:b/'))).toBe('a_b')
    expect(path.basename(standIn(box, '~/..'))).toBe('folder')
  })

  it('stands for the folder there, with what is in it', () => {
    const root = standIn(box, '/srv/web app/')
    const sub = path.join(root, 'api', 'src')
    fs.mkdirSync(sub, { recursive: true })
    expect(placeOf(sub)).toMatchObject({ kind: 'ssh', machine: { id: box.id }, path: '/srv/web app/api/src' })
    expect(placeOf(root)).toMatchObject({ path: '/srv/web app' })
    expect(placeOf(standIn(box, '/'))).toMatchObject({ path: '/' })
    expect(placeOf(standIn(box, '~/..'))).toMatchObject({ path: '~/..' })
    expect(placeOf(standInBase())).toBeNull()
    expect(badgeOf(root)).toBe('build')
  })

  it('is an ordinary folder while its machine is not in use', () => {
    const root = standIn(box, '/srv/web app/')
    store.setEnabled(box.id, false)
    expect([placeOf(root), badgeOf(root), shellCommand(root)]).toEqual([null, null, null])
    store.setEnabled(box.id, true)
    expect(badgeOf(root)).toBe('build')
  })

  it('counts only where Cosmo made it', () => {
    const dir = folder('cloned')
    write(path.join(dir, '.cosmo', 'remote.json'), JSON.stringify({ machine: box.id, folder: '/' }))
    expect(placeOf(dir)).toBeNull()
  })

  it('of the earlier layout is found', () => {
    const old = path.join(standInBase(), box.id, '1', 'legacy')
    write(path.join(old, '.cosmo', 'remote.json'), JSON.stringify({ machine: box.id, path: '/legacy' }))
    expect(placeOf(old)).toMatchObject({ path: '/legacy' })
    expect(standIn(box, '/legacy/')).toBe(old)
  })
})

describe('what runs on a machine', () => {
  it('goes through ssh with a terminal, and starts the saved forwards', () => {
    store.addForward(box.id, { remote_port: 80, local_port: 4100, label: null })
    const root = standIn(box, '/srv/web app/')
    const [program, args] = shellCommand(root)!
    expect(path.basename(program)).toMatch(/^ssh/)
    expect(args.slice(0, 2)).toEqual(['-t', '-C'])
    expect(args.at(-1)).toContain('/srv/web app')
    expect(forwards.state(4100)).toEqual({ kind: 'running' })
    forwards.stopAll()
    expect(shellCommand(folder())).toBeNull()
  })

  it.each([
    ['C:\\Users\\me\\npm\\claude.CMD', 'claude'],
    ['/usr/local/bin/codex', 'codex'],
    ['tool.v2', 'tool.v2']
  ])('%s is %s there', (here, there) => {
    store.addWsl('Ubuntu', 'u')
    const [program, args] = agentCommand('\\\\wsl.localhost\\Ubuntu\\srv', here, ['a b'], [])!
    expect([program, args.at(-1)]).toEqual(['wsl.exe', `${there} 'a b'`])
    store.remove('u')
  })

  it('never gets a secret, and does get the settings', () => {
    const secrets = ['OPENAI_API_KEY', 'GH_TOKEN', 'SESSION_TOKENS', 'DB_PASSWORD', 'PGPASS', 'MYSQL_PWD', 'BASIC_AUTH', 'AUTHORIZATION', 'AWS_CREDENTIALS', 'Cookie', 'PRIVATE_URL']
    const env: [string, string][] = [
      ...secrets.map((name): [string, string] => [name, 'hidden']),
      ['DATABASE_URL', 'postgres://me:hidden@db/x'],
      ['CLAUDE_CODE_MODEL', 'opus'],
      ['COSMO_RUN_ID', 'r1'],
      ['MAX_THINKING_TOKENS', '8000'],
      ['GIT_AUTHOR_NAME', 'Me'],
      ['DOCS_URL', 'https://example.org/a@b']
    ]
    const line = agentCommand(standIn(box, '/srv/web app/'), 'claude', [], env)![1].at(-1)!
    forwards.stopAll()
    expect(line).not.toContain('hidden')
    for (const kept of ['CLAUDE_CODE_MODEL=opus', 'COSMO_RUN_ID=r1', 'MAX_THINKING_TOKENS=8000', 'GIT_AUTHOR_NAME=Me', 'DOCS_URL=https://example.org/a@b']) expect(line).toContain(kept)
  })
})

describe('a WSL distro', () => {
  it('is a place once it is a machine', () => {
    const share = '\\\\wsl.localhost\\ubuntu\\home\\me\\proj'
    expect(placeOf(share)).toBeNull()
    store.addWsl('Ubuntu', null)
    expect(placeOf(share)).toEqual({ kind: 'wsl', distro: 'ubuntu', path: '/home/me/proj' })
    expect(badgeOf(share)).toBe('WSL · ubuntu')
    expect(shellCommand(share)).toEqual(['wsl.exe', ['-d', 'ubuntu', '--cd', '/home/me/proj']])
  })

  it.each([
    ['\\\\wsl.localhost\\Ubuntu\\home\\me\\proj', { distro: 'Ubuntu', path: '/home/me/proj' }],
    ['\\\\WSL$\\Ubuntu', { distro: 'Ubuntu', path: '/' }],
    ['\\\\?\\UNC\\wsl.localhost\\Debian\\srv\\', { distro: 'Debian', path: '/srv' }],
    ['//wsl.localhost/Ubuntu/tmp/x', { distro: 'Ubuntu', path: '/tmp/x' }],
    ['\\\\wsl.localhost\\', null],
    ['\\\\fileserver\\share\\x', null],
    ['D:\\work', null]
  ])('share %s', (share, place) => expect(splitUnc(share)).toEqual(place))

  it('has a share for each folder', () => {
    expect(unc('Ubuntu', '/home/me/proj')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\proj')
    expect(unc('Ubuntu', '/')).toBe('\\\\wsl.localhost\\Ubuntu\\')
  })

  it('runs commands without words of their own being read twice', () => {
    expect(shellArgv('Ubuntu', '/home/me')[1]).toEqual(['-d', 'Ubuntu', '--cd', '/home/me'])
    const [program, args] = execArgv('Ubuntu', '/srv', "codex --model 'a b'")
    expect([program, args.slice(0, 7), args.at(-1)]).toEqual(['wsl.exe', ['-d', 'Ubuntu', '--cd', '/srv', '--exec', '/bin/sh', '-c'], "codex --model 'a b'"])
  })

  it('is listed in any language and either encoding', () => {
    const table = '  NAME                   STATE           VERSION\r\n* Ubuntu-24.04           Running         2\r\n  Debian GNU Linux       Wird beendet    1\r\n  Debian                 Stopped         2\r\n'
    const names = 'Ubuntu-24.04\r\nDebian GNU Linux\r\n\r\nDebian\r\n'
    for (const text of [Buffer.from(table), Buffer.from(`\uFEFF${table}`, 'utf16le')]) {
      expect(readDistros(names, 'Ubuntu-24.04\r\n', decode(text))).toEqual([
        { name: 'Ubuntu-24.04', running: true, default: true, version: 2 },
        { name: 'Debian GNU Linux', running: false, default: false, version: 1 },
        { name: 'Debian', running: false, default: false, version: 2 }
      ])
    }
    expect(readDistros('', '', 'Windows Subsystem for Linux has no installed distributions.')).toEqual([])
  })
})
