import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { detect, openAt, opensSsh, remoteArgs } from '../../src/core/open_in'
import type { Machine } from '../../src/core/remote'
import { bin, folder, program, root } from './util/sandbox'

const PATH = process.env.PATH
const machine = (target: string, port: number | null = null): Machine => ({ id: 'm', label: 'box', kind: 'ssh', target, port, distro: '', enabled: true, forwards: [] })

it('finds the editors on PATH and starts one on a folder', async () => {
  const log = path.join(root, 'opened')
  program('zed', `fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify([args, process.cwd()]))`)
  process.env.PATH = `${path.join(root, 'none')}${path.delimiter}${bin}`
  const editors = await detect()
  process.env.PATH = PATH
  const zed = editors.find((e) => e.id === 'zed')!
  expect(path.dirname(zed.exe)).toBe(bin)
  expect(editors.filter((e) => e.exe.startsWith(bin))).toEqual([{ id: 'zed', label: 'Zed', exe: zed.exe }])
  const dir = folder('my shop')
  await openAt(zed, dir)
  await expect.poll(() => fs.existsSync(log) && fs.readFileSync(log, 'utf8')).toBe(JSON.stringify([[dir], dir]))
  await expect(openAt({ ...zed, exe: path.join(root, 'gone') }, dir)).rejects.toThrow(/^Zed: /)
})

describe('on an SSH machine', () => {
  it.each([
    ['cursor', 'you@server', null, '/srv/app', ['--remote', 'ssh-remote+you@server', '/srv/app']],
    ['vscode', 'workbox', null, '~/proj', ['--remote', 'ssh-remote+workbox', '~/proj']],
    ['vscode', 'you@server', 22, '/srv', ['--remote', 'ssh-remote+you@server', '/srv']],
    ['zed', 'you@server', null, '/srv/my app', ['ssh://you@server:22/srv/my%20app']],
    ['zed', 'you@server', 2222, '/srv', ['ssh://you@server:2222/srv']],
    ['zed', 'you@fe80::1', null, '/srv', ['ssh://you@[fe80::1]:22/srv']],
    ['zed', 'workbox', null, '/home/me', ['ssh://workbox/home/me']]
  ])('%s opens a folder of %s (port %s)', (id, target, port, dir, args) => {
    expect(remoteArgs(id, machine(target, port), dir)).toEqual(args)
  })

  it('an editor says what it cannot open', () => {
    expect(() => remoteArgs('vscode', machine('you@server', 2222), '/srv')).toThrow('box uses port 2222: add an alias for it')
    expect(() => remoteArgs('zed', machine('workbox'), '~/proj')).toThrow('Zed opens SSH folders by absolute path')
    expect(() => remoteArgs('idea', machine('workbox'), '/srv')).toThrow('this editor opens only folders on this computer')
    for (const target of ['', '-oProxyCommand=x', 'a\nb']) expect(() => remoteArgs('vscode', machine(target), '/srv')).toThrow('box has no usable SSH target')
    expect(['vscode', 'sublime'].map(opensSsh)).toEqual([true, false])
  })
})
