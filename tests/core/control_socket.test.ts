import fs from 'node:fs'
import type { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MethodError, type Handler, type Request } from '../../src/core/control_messages'
import { call, CallFailure, connect, endpoint, matchesAny, privateFolder, Side, subscribe } from '../../src/core/control_socket'

const unix = process.platform !== 'win32'
let dir: string
const sides: Side[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
})

afterEach(() => {
  for (const side of sides.splice(0)) side.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

async function listen(handler: Handler): Promise<Side> {
  const side = await Side.start(endpoint(dir, process.pid + sides.length), handler)
  sides.push(side)
  return side
}

const request = (method: string, params: unknown = {}): Request => ({ id: 'mine', method, params, workspace: null })

async function send(side: Side, text: string): Promise<Socket> {
  const socket = await connect(side.endpoint)
  socket.write(text)
  return socket
}

/** The JSON lines a socket gives, as they come. */
function lines(socket: Socket): Record<string, unknown>[] {
  const got: Record<string, unknown>[] = []
  let rest = ''
  socket.on('data', (chunk) => {
    const parts = (rest + chunk.toString()).split('\n')
    rest = parts.pop()!
    got.push(...parts.map((p) => JSON.parse(p) as Record<string, unknown>))
  })
  return got
}

describe('requests', () => {
  it('answers with the client’s id and hands the app ids of its own', async () => {
    const seen: Request[] = []
    const side = await listen((r) => {
      seen.push(r)
      if (r.method === 'app.ping') return { pong: true }
      throw new MethodError('unknown_method', 'no')
    })
    expect(await call(side.endpoint, request('app.ping'), 5000)).toEqual({ id: 'mine', result: { pong: true } })
    expect(await call(side.endpoint, request('nope'), 5000)).toEqual({ id: 'mine', error: { code: 'unknown_method', message: 'no' } })
    expect(seen.every((r) => r.id.startsWith('sock-'))).toBe(true)
    expect(new Set(seen.map((r) => r.id)).size).toBe(2)
  })

  it('answers what one connection asks in order, and what is not a request with an error', async () => {
    const side = await listen(async (r) => {
      if (r.method === 'slow') await new Promise((go) => setTimeout(go, 50))
      return r.method
    })
    const socket = await send(side, '{"id":"1","method":"slow"}\nnot json\n\n{"id":"2"}\n{"id":"3","method":"fast"}\n')
    const got = lines(socket)
    await expect.poll(() => got.length).toBe(4)
    expect(got[0]).toEqual({ id: '1', result: 'slow' })
    expect(got[1]).toMatchObject({ id: '', error: { code: 'invalid_request', message: expect.stringMatching(/^not JSON: /) as string } })
    expect(got[2]).toEqual({ id: '2', error: { code: 'invalid_request', message: '`method` is required' } })
    expect(got[3]).toEqual({ id: '3', result: 'fast' })
    socket.destroy()
  })

  it('refuses a line over 8 MiB and closes', async () => {
    const side = await listen(() => 'never')
    const socket = await connect(side.endpoint)
    const got = lines(socket)
    const closed = new Promise((resolve) => socket.on('close', resolve))
    socket.on('error', () => {})
    socket.write('x'.repeat(9 << 20))
    await closed
    expect(got).toEqual([{ id: '', error: { code: 'invalid_request', message: 'a request is at most 8 MiB' } }])
  })

  it('tells a call why it got no answer', async () => {
    const side = await listen((r) => (r.method === 'wait' ? new Promise(() => {}) : null))
    await expect(call(endpoint(dir, 1), request('x'), 1000)).rejects.toMatchObject({ kind: 'connect' })
    await expect(call(side.endpoint, request('wait'), 100)).rejects.toMatchObject({ kind: 'timeout' })
    const waiting = call(side.endpoint, request('wait'), 5000)
    waiting.catch(() => {})
    await expect.poll(() => side.hasSubscribers()).toBe(false)
    await new Promise((go) => setTimeout(go, 50))
    side.close()
    await expect(waiting).rejects.toThrow('the app closed the connection')
    await expect(waiting).rejects.toBeInstanceOf(CallFailure)
  })

  it('tells the app when a client left before its answer', async () => {
    let gone: AbortSignal | null = null
    const side = await listen((_, signal) => {
      gone = signal
      return new Promise(() => {})
    })
    const socket = await send(side, '{"id":"w","method":"pane.wait"}\n')
    await expect.poll(() => gone).not.toBeNull()
    socket.destroy()
    await expect.poll(() => gone!.aborted).toBe(true)
  })

  // P2
  it('serves 64 connections, and one more when another has left', async () => {
    const side = await listen(({ method }) => method)
    const held = await Promise.all(Array.from({ length: 64 }, () => send(side, '{"id":"1","method":"held"}\n')))
    await Promise.all(held.map((socket) => new Promise((answered) => socket.once('data', answered))))
    await expect(call(side.endpoint, request('more'), 2000)).rejects.toBeInstanceOf(CallFailure)
    held[0]!.destroy()
    await expect.poll(() => call(side.endpoint, request('more'), 2000).then(({ result }) => result, () => null)).toBe('more')
    for (const socket of held) socket.destroy()
  })

  it('closes a connection that asks nothing for ten seconds, and one that reads no answer', async () => {
    const side = await listen(() => 'x'.repeat(1 << 20))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const closed = (socket: Socket): Promise<true> => new Promise((done) => socket.on('error', () => {}).on('close', () => done(true)))
      const silent = closed(await connect(side.endpoint))
      const deaf = await send(side, '{"id":"1","method":"much"}\n'.repeat(20))
      deaf.pause()
      // The server has both by then.
      await new Promise((soon) => setImmediate(soon))
      await call(side.endpoint, request('between'), 5000)
      vi.advanceTimersByTime(10_001)
      expect(await silent).toBe(true)
      deaf.resume()
      expect(await closed(deaf)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not take up what a client asked before it left', async () => {
    const taken: string[] = []
    const first = Promise.withResolvers<void>()
    const side = await listen(async ({ method }, gone) => {
      taken.push(method)
      if (method !== 'first') return
      gone.addEventListener('abort', () => first.resolve())
      await first.promise
    })
    const socket = await send(side, '{"id":"1","method":"first"}\n{"id":"2","method":"second"}\n')
    await expect.poll(() => taken).toEqual(['first'])
    socket.destroy()
    await first.promise
    // Another client is served after it, so the server has been through the first one's lines.
    await call(side.endpoint, request('third'), 5000)
    expect(taken).toEqual(['first', 'third'])
  })

  it('lets a subscriber go when it leaves, without an event being due', async () => {
    const side = await listen(() => ({ subscribed: true }))
    const socket = await send(side, '{"id":"s","method":"events.subscribe","params":{"subscriptions":[{"event":"terminal.opened"}]}}\n')
    await expect.poll(() => side.hasSubscribers()).toBe(true)
    socket.destroy()
    await expect.poll(() => side.hasSubscribers()).toBe(false)
  })
})

describe('events', () => {
  it('sends a subscriber what it asked for, after the acknowledgement', async () => {
    const side = await listen(() => ({ subscribed: true }))
    const got: Record<string, unknown>[] = []
    const done = subscribe(side.endpoint, request('events.subscribe', { subscriptions: [{ event: 'terminal.opened' }] }), (line) => got.push(line) < 2)
    await expect.poll(() => side.hasSubscribers()).toBe(true)
    side.emit({ event: 'terminal.closed', terminal: 'ws1.term1' })
    side.emit({ event: 'terminal.opened', terminal: 'ws1.term2' })
    expect(await done).toBeNull()
    expect(got).toEqual([
      { id: 'mine', result: { subscribed: true } },
      { event: 'terminal.opened', terminal: 'ws1.term2' }
    ])
    await expect.poll(() => side.hasSubscribers()).toBe(false)
  })

  it('gives the error of a refused subscription, and says when nobody listens', async () => {
    const side = await listen(() => {
      throw new MethodError('invalid_params', 'no such event')
    })
    expect(await subscribe(side.endpoint, request('events.subscribe'), () => true)).toEqual({ code: 'invalid_params', message: 'no such event' })
    expect(side.hasSubscribers()).toBe(false)
    const nobody = await subscribe(endpoint(dir, 1), request('events.subscribe'), () => true)
    expect(nobody).toMatchObject({ code: 'failed', message: expect.stringMatching(/^cannot reach Cosmo at /) as string })
  })

  it('narrows by the fields an event carries', () => {
    const event = { event: 'agent.status', terminal: 't1', status: 'idle' }
    const cases: [unknown[], boolean][] = [
      [[{ event: 'agent.status' }], true],
      [[{ event: 'agent.status', terminal: 't1' }], true],
      [[{ event: 'agent.status', terminal: 't2' }], false],
      [[{ event: 'agent.status', other: 'x' }], true],
      [[{ event: 'nope' }, { event: 'agent.status', status: 'idle' }], true],
      [['agent.status', null], false],
      [[], false]
    ]
    for (const [filters, takes] of cases) expect(matchesAny(filters, event), JSON.stringify(filters)).toBe(takes)
  })
})

describe('the endpoint', () => {
  it.runIf(unix)('is a socket only this user can open, and goes when it closes', async () => {
    const side = await listen(() => null)
    expect(fs.statSync(side.endpoint).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(side.endpoint)).mode & 0o777).toBe(0o700)
    side.close()
    await expect.poll(() => fs.existsSync(side.endpoint)).toBe(false)
  })

  it.runIf(unix)('takes the place of a socket nobody answers on, never of one in use', async () => {
    const side = await listen(() => 'first')
    await expect(Side.start(side.endpoint, () => null)).rejects.toThrow(/EADDRINUSE/)
    expect((await call(side.endpoint, request('x'), 1000)).result).toBe('first')
    const left = endpoint(dir, 1)
    fs.mkdirSync(path.dirname(left), { recursive: true })
    fs.writeFileSync(left, '')
    sides.push(await Side.start(left, () => 'second'))
    expect((await call(left, request('x'), 1000)).result).toBe('second')
  })

  it.runIf(unix)('uses a short path in the temp folder when the settings folder is too long', () => {
    const long = path.join(dir, 'x'.repeat(100))
    expect(endpoint(long, 7)).toMatch(/cosmo-\d+[/][0-9a-f]{8}-7\.sock$/)
    expect(endpoint('/tmp/c', 7)).toBe('/tmp/c/control/7/cosmo.sock')
  })

  it.runIf(unix)('has a private folder: an open one is closed again, a link in its place is refused', () => {
    const folder = path.join(dir, 'a', 'b')
    const mode = () => fs.statSync(folder).mode & 0o777
    privateFolder(folder)
    expect(mode()).toBe(0o700)
    fs.chmodSync(folder, 0o755)
    privateFolder(folder)
    expect(mode()).toBe(0o700)
    fs.symlinkSync(folder, path.join(dir, 'link'))
    expect(() => privateFolder(path.join(dir, 'link'))).toThrow('is not a private folder of this user')
  })
})
