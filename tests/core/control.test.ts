import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  allMethods, call, CallError, Instance, instances, known, MethodError, pick, type Request, schemaJson, Server, socketPath, subscribe
} from '../../src/core/control'
import { processStarted } from '../../src/core/pid'

let dir: string
let server: Server | null = null

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  process.env.COSMO_CONFIG_DIR = dir
  delete process.env.COSMO_SOCKET_PATH
})

afterEach(() => {
  server?.close()
  server = null
  fs.rmSync(dir, { recursive: true, force: true })
})

const own = () => path.join(dir, 'control', String(process.pid))
const me = async () => (await instances()).find((i) => i.pid === process.pid)!

function answer(request: Request): unknown {
  if (request.method === 'app.ping') return { workspace: request.workspace, params: request.params }
  throw new MethodError('unknown_method', 'no')
}

describe('the app', () => {
  it('is found by the workspace it has open, and answers over its socket', async () => {
    server = await Server.start(answer)
    server.announce(['/w/one', dir], dir)
    const running = await instances()
    expect(running).toHaveLength(1)
    expect(running[0]).toMatchObject({ pid: process.pid, workspaces: ['/w/one', dir], active: dir, socket: socketPath() })
    expect(pick(running, path.join(dir, 'src'))?.pid).toBe(process.pid)
    expect(await call(running[0]!, 'app.ping', { a: 1 }, dir, 5000)).toEqual({ workspace: dir, params: { a: 1 } })
    const refused = { kind: 'app', message: 'no (unknown_method)', body: { code: 'unknown_method' } }
    await expect(call(running[0]!, 'nope', {}, null, 5000)).rejects.toMatchObject(refused)
    server.close()
    expect(await instances()).toEqual([])
    expect(fs.existsSync(own())).toBe(false)
  })

  it('answers requests left as files when the socket is not reachable', async () => {
    server = await Server.start(answer)
    const app: Instance = { ...(await me()), socket: path.join(dir, 'nobody.sock') }
    expect(await call(app, 'app.ping', {}, null, 5000)).toEqual({ workspace: null, params: {} })
    await expect(call(app, 'nope', {}, null, 5000)).rejects.toThrow('no (unknown_method)')
    expect(fs.readdirSync(path.join(own(), 'req'))).toEqual([])
    expect(fs.readdirSync(path.join(own(), 'resp'))).toEqual([])
  })

  it('streams events', async () => {
    server = await Server.start(() => ({ subscribed: true }))
    const got: unknown[] = []
    const done = subscribe(await me(), { subscriptions: [{ event: 'tab.opened' }] }, null, (line) => got.push(line.event ?? 'ack') < 2)
    await expect.poll(() => server!.hasSubscribers()).toBe(true)
    server.emit({ event: 'tab.opened' })
    await done
    expect(got).toEqual(['ack', 'tab.opened'])
  })

  it('writes its card only when it changed', async () => {
    server = await Server.start(answer)
    server.announce([dir], null)
    const card = path.join(own(), 'app.json')
    fs.rmSync(card)
    server.announce([dir], null)
    expect(fs.existsSync(card)).toBe(false)
    server.announce([dir], dir)
    expect(Instance.from(JSON.parse(fs.readFileSync(card, 'utf8'))).active).toBe(dir)
  })

  it('clears the folders of apps that are gone', async () => {
    const gone = path.join(dir, 'control', '99999999')
    fs.mkdirSync(path.join(gone, 'req'), { recursive: true })
    server = await Server.start(answer)
    expect(fs.existsSync(gone)).toBe(false)
  })
})

describe('a client', () => {
  it('says why there is no answer', async () => {
    const nobody: Instance = { pid: process.pid, started: 0, version: '', workspaces: [], active: null }
    await expect(call(nobody, 'app.ping', {}, null, 100)).rejects.toThrow('Cosmo is not running (open the app first)')
    await expect(subscribe(nobody, {}, null, () => true)).rejects.toBeInstanceOf(CallError)
    // A folder nobody reads.
    fs.mkdirSync(path.join(own(), 'req'), { recursive: true })
    await expect(call(nobody, 'app.ping', {}, null, 100)).rejects.toThrow('Cosmo did not answer in time')
    expect(fs.readdirSync(path.join(own(), 'req'))).toEqual([])
  })

  it('takes a card for its process only when that process wrote it', async () => {
    const started = (await processStarted(process.pid))!
    const card: Instance = { pid: process.pid, started, version: '', workspaces: [], active: null }
    expect(await Instance.running(card)).toBe(true)
    expect(await Instance.running({ ...card, started: started - 120 })).toBe(false)
  })
})

describe('the schema', () => {
  it('lists every method once', () => {
    const names = (schemaJson().methods as { method: string }[]).map((m) => m.method)
    expect(new Set(names).size).toBe(names.length)
    expect(names.length).toBe(allMethods().length)
    expect([known('terminal.read'), known('pane.input'), known('terminal.nope')]).toEqual([true, true, false])
  })
})
