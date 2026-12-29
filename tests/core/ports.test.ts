import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { attribute, type Listener, listeners, namesFolder, onePerProcess, opener, parseLsof, parseNetstat, parseProcNet, stop } from '../../src/core/ports'
import { processAlive } from '../../src/core/pid'
import { ProcessTable } from '../../src/core/process_table'
import { sleep } from '../../src/core/util/async'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-ports-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
const WINDOWS = process.platform === 'win32'

const listener = (cwd: string | null, command = ''): Listener => ({ port: 3000, address: '127.0.0.1', pid: 1, process: 'node', command, cwd })

describe('what the systems list', () => {
  it('netstat, in any language', () => {
    const text = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100
  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN         4242
  TCP    [::1]:5173             [::]:0                 LISTENING       4242
  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     4242
  UDP    0.0.0.0:500            *:*                                    3000
`
    expect(onePerProcess(parseNetstat(text))).toEqual([
      { address: '0.0.0.0', port: 135, pid: 1100 },
      { address: '127.0.0.1', port: 5173, pid: 4242 }
    ])
  })

  it('/proc/net/tcp', () => {
    const row = (address: string, state: string): string => `   0: ${address} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 4567 1 0`
    const text = ['  sl  local_address rem_address   st', row('0100007F:0BB8', '0A'), row('00000000000000000000000001000000:1F90', '0A'), row('0100007F:0BB9', '01'), ''].join('\n')
    expect(parseProcNet(text)).toEqual([
      { address: '127.0.0.1', port: 3000, inode: '4567' },
      { address: '::1', port: 8080, inode: '4567' }
    ])
  })

  it('lsof', () => {
    expect(parseLsof('p12\nf3\nn*:5173\nf4\nn[::1]:80\np13\nn/work/app\n')).toEqual([
      { pid: 12, name: '*:5173' },
      { pid: 12, name: '[::1]:80' },
      { pid: 13, name: '/work/app' }
    ])
  })
})

describe('whose port it is', () => {
  it('is that of the program that opened it, not of one that got the socket from it (P24)', () => {
    const table = new ProcessTable([[20, 1], [30, 20], [40, 30], [50, 1]].map(([pid, ppid]) => ({ pid: pid!, ppid: ppid!, pgid: 0, tpgid: 0, name: '', started: 0, cpu: 0, memory: 0 })))
    expect(opener([40, 20, 30], table)).toBe(20)
    // The one between them closed it.
    expect(opener([40, 20], table)).toBe(20)
    // Who opened it has ended.
    expect(opener([50, 40, 30], table)).toBe(30)
    expect(opener([40], table)).toBe(40)
    expect(opener([], table)).toBeNull()
  })

  it('the deepest folder the process runs in, else the one its command names', () => {
    const repo = path.join(root, 'repo')
    const tree = path.join(repo, 'trees', 'one')
    fs.mkdirSync(tree, { recursive: true })
    const owner = (l: Listener): unknown => attribute([l], [repo, tree]).map((p) => [p.owner, p.matched])[0]
    expect(owner(listener(path.join(tree, 'web')))).toEqual([tree, 'cwd'])
    expect(owner(listener(repo))).toEqual([repo, 'cwd'])
    expect(owner(listener('/', `node ${path.join(tree, 'server.js')}`))).toEqual([tree, 'command'])
    expect(owner(listener(`${repo}x`, 'node server.js'))).toBeUndefined()
    expect(owner(listener(null))).toBeUndefined()
  })

  it.skipIf(WINDOWS)('a folder opened through a link', () => {
    fs.mkdirSync(path.join(root, 'real'))
    const link = path.join(root, 'link')
    fs.symlinkSync(path.join(root, 'real'), link)
    expect(attribute([listener(path.join(root, 'real', 'web'))], [link])[0]).toMatchObject({ owner: link, matched: 'cwd' })
    expect(attribute([listener('/', `node ${link}/x.js`)], [link])[0]).toMatchObject({ owner: link, matched: 'command' })
  })

  it('a command names a folder only as a whole path', () => {
    const app = '/work/app'
    const named = ['node /work/app/server.js', 'vite --root "/work/app"', 'serve --dir=/work/app', 'python -m http.server -d /work/app', 'node /work/app-old/x.js /work/app/y.js']
    const other = ['node /work/app-old/server.js', 'node /work/apps/server.js', 'node /home/me/work/app/server.js']
    for (const command of named) expect(namesFolder(command, app), command).toBe(true)
    for (const command of other) expect(namesFolder(command, app), command).toBe(false)
    expect(namesFolder('node /', '')).toBe(false)
    const folder = WINDOWS ? 'C:\\work\\app' : app
    expect(attribute([listener(null, `node ${folder}-old/server.js`)], [folder])).toEqual([])
  })
})

describe('a real server', () => {
  const SERVER = `
    const server = require('node:http').createServer().listen(0, '127.0.0.1', () => {
      const worker = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
      console.log(JSON.stringify([server.address().port, worker.pid]))
    })`

  /** Its command names the folder: Windows does not tell where a program runs. */
  async function start(): Promise<{ child: ChildProcess; port: number; worker: number }> {
    const child = spawn(process.execPath, ['-e', SERVER, root], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    const line = await new Promise<Buffer>((go) => child.stdout.once('data', go))
    const [port, worker] = JSON.parse(line.toString()) as [number, number]
    return { child, port, worker }
  }

  it('is listed with its folder and command, and stops with what it started', async () => {
    const { child, port, worker } = await start()
    try {
      const mine = attribute(await listeners(), [root]).find((p) => p.port === port)
      expect(mine).toMatchObject({ pid: child.pid, address: '127.0.0.1', matched: WINDOWS ? 'command' : 'cwd' })
      expect(mine!.command).toContain('createServer')
      expect(mine!.process).toMatch(/node/i)
      const ended = new Promise((go) => child.once('exit', go))
      await stop(child.pid!)
      await ended
      while (processAlive(worker)) await sleep(10)
    } finally {
      child.kill('SIGKILL')
    }
  })

  it.runIf(process.platform === 'linux')('is listed once, as the one that opened it, when what it started holds its socket, too (P24)', async () => {
    const script = `
      const server = require('node:net').createServer().listen(0, '127.0.0.1', () => {
        require('node:child_process').spawn(process.execPath, ['-e', 'console.log(process.argv[1]); setInterval(() => {}, 1000)', server.address().port], { stdio: ['ignore', 'inherit', 'ignore', server._handle.fd] })
      })`
    const child = spawn(process.execPath, ['-e', script], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      const port = Number(await new Promise<Buffer>((go) => child.stdout.once('data', go)))
      expect((await listeners()).filter((one) => one.port === port).map(({ pid }) => pid)).toEqual([child.pid])
    } finally {
      await stop(child.pid!, true)
    }
  })

  it.skipIf(WINDOWS)('one that does not end when it is asked ends by force', async () => {
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => console.log('no')); setInterval(() => {}, 1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'] })
    const says = (): Promise<string> => new Promise((go) => child.stdout.once('data', (data: Buffer) => go(data.toString().trim())))
    try {
      expect(await says()).toBe('up')
      const answer = says()
      await stop(child.pid!)
      expect(await answer).toBe('no')
      expect(processAlive(child.pid!)).toBe(true)
      const ended = new Promise((go) => child.once('exit', (_, signal) => go(signal)))
      await stop(child.pid!, true)
      expect(await ended).toBe('SIGKILL')
    } finally {
      child.kill('SIGKILL')
    }
  })

  it('Cosmo itself, what holds it and the system are never stopped', async () => {
    for (const pid of [process.pid, process.ppid, 4, 1, 0, -1, 1.5]) await expect(stop(pid), `${pid}`).rejects.toThrow(/not stopping/)
    await expect(stop(999_999_999)).rejects.toThrow()
  })
})
