import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, expect, it, vi } from 'vitest'
import { bin, program, read, root, write } from '../util/sandbox'
import type { Machine } from '../../../src/core/remote'
import * as ssh from '../../../src/core/remote/ssh'
import { browse, tools } from '../../../src/core/remote/tools'

const machine = (target: string): Machine => ({ id: `m-${target}`, label: target, kind: 'ssh', target, port: null, distro: '', enabled: true, forwards: [] })
const log = path.join(root, 'ssh.log')
const there = path.join(root, 'there')

/** Stands for `ssh`: runs the command in a home of its own, whose login shell greets first and finds only what is in `there/bin`. */
beforeAll(() => {
  program('ssh', `
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')
    if (args.includes('-O')) process.exit(255)
    const there = ${JSON.stringify(there)}
    process.exitCode = require('child_process').spawnSync('/bin/sh', ['-c', args.at(-1)], { stdio: 'inherit', cwd: there, env: { HOME: there, SHELL: path.join(there, 'shell'), PATH: '/usr/bin:/bin' } }).status`)
  write(path.join(there, 'shell'), `#!/bin/sh\necho 'Welcome! cosmo is not a word here.'\nPATH='${there}/bin'\nexport PATH\nfor last; do :; done\nexec /bin/sh -c "$last"\n`)
  fs.chmodSync(path.join(there, 'shell'), 0o755)
  fs.mkdirSync(path.join(there, 'bin'))
  // Only the stand-in: the real one is in another folder of the system.
  vi.stubEnv('PATH', `${bin}:/bin`)
  return () => vi.unstubAllEnvs()
})

const install = (name: string, says = ''): void => {
  write(path.join(there, 'bin', name), `#!/bin/sh\necho '${says}'\n`)
  fs.chmodSync(path.join(there, 'bin', name), 0o755)
}

it.skipIf(process.platform === 'win32')('git and the agents of a machine are found as its login shell finds them', async () => {
  expect(await tools(machine('bare'))).toEqual({ git: null, agents: [] })
  install('git', 'git version 2.39.5 (Apple Git-154)')
  install('claude')
  install('codex')
  const { git, agents } = await tools(machine('full'))
  expect(git).toBe('2.39.5')
  // Those that share a program are one.
  expect(agents).toEqual(['claude_code', 'codex'])
})

it.skipIf(process.platform === 'win32')('the folders of a machine, and which are repositories', async () => {
  for (const name of ['shop/.git', 'shop/src', 'a: b|c', "it's \"$x\"", 'ünal', '.hidden']) fs.mkdirSync(path.join(there, 'code', name), { recursive: true })
  write(path.join(there, 'code/notes.txt'))
  fs.symlinkSync(path.join(there, 'code/shop'), path.join(there, 'code/linked'))
  const code = await browse(machine('box'), '~/code')
  expect(code).toMatchObject({ path: path.join(there, 'code'), git: false })
  expect(code!.folders.toSorted((a, b) => (a.name < b.name ? -1 : 1))).toEqual([
    { name: 'a: b|c', git: false }, { name: "it's \"$x\"", git: false }, { name: 'linked', git: true }, { name: 'shop', git: true }, { name: 'ünal', git: false }
  ])
  expect(await browse(machine('box'), path.join(there, 'code/shop'))).toMatchObject({ git: true, folders: [{ name: 'src', git: false }] })
  expect(await browse(machine('box'), "~/code/it's \"$x\"")).toMatchObject({ folders: [] })
  expect((await browse(machine('box'), ''))!.path).toBe(there)
  expect(await browse(machine('box'), '~/gone')).toBeNull()
  expect(await browse(machine('box'), '~/code/notes.txt')).toBeNull()
})

it.skipIf(process.platform === 'win32')('hanging up ends the shared connection, and never asks anything', async () => {
  await ssh.hangUp(machine('ops@box'))
  const args = JSON.parse(read(log).trim().split('\n').at(-1)!) as string[]
  expect(args.slice(0, 2)).toEqual(['-O', 'exit'])
  expect(args).toContain('BatchMode=yes')
  expect(args.at(-1)).toBe('ops@box')
})
