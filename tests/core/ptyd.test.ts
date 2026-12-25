import { folder, root } from './util/sandbox'
import { endLater, ended, shows, text, until } from './util/terminal'
import { SH, WINDOWS } from './util/windows'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect as open } from '../../src/core/control_socket'
import { infoFile, newEndpoint, PROTOCOL, readInfo } from '../../src/core/ptyd'
import { type Client, connect } from '../../src/core/ptyd/client'
import { Link, type Receiver } from '../../src/core/ptyd/ipc'
import type { Told } from '../../src/core/ptyd/messages'
import { type Core, run } from '../../src/core/ptyd/server'
import { TermSession } from '../../src/core/term'
import { prepare } from '../../src/core/term/command'
import { Vt } from '../../src/core/vt'

const cores: Core[] = []
const clients: Client[] = []
afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  await Promise.all(cores.splice(0).map((core) => core.stop()))
  vi.useRealTimers()
})

async function core(dir = folder('c'), idle?: number): Promise<{ core: Core; dir: string }> {
  const core = await run(dir, idle)
  cores.push(core)
  return { core, dir }
}
async function app(dir: string): Promise<Client> {
  const client = await connect(dir)
  clients.push(client)
  return client
}
/** A session that runs `script`; without one a shell, once it is at its prompt: what is typed before would show ahead of that. */
async function shell(client: Client, key: string, script: string | null = null, history: Uint8Array | null = null, meta = {}): Promise<TermSession> {
  const command = prepare(SH, ['-c', script ?? `exec '${SH}'`], root, [['PS1', '$ ']])
  const session = endLater(TermSession.kept(await client.spawn(key, meta, command, 80, 24, history), key, Date.now()))
  if (script === null) await shows(session, '$')
  return session
}
const follow = async (client: Client, key: string): Promise<TermSession> =>
  endLater(TermSession.kept(client.attach((await client.list()).find((one) => one.key === key)!, 80, 24), key, Date.now()))
/** A line that prints `word` without having it in itself. */
const say = (word: string): string => `echo ${word.slice(0, 2)}""${word.slice(2)}\r`
/** Cut every connection, as when the computer runs out of something. */
const cut = (core: Core): void => core['apps'].forEach((one) => one.link.destroy())

describe('a session', () => {
  it('goes on without the app, and shows the next one what it did meanwhile', async () => {
    const { core: running, dir } = await core()
    const first = await app(dir)
    const session = await shell(first, 'term-1', null, null, { kind: 'terminal' })
    session.input(say('first'))
    await shows(session, '\nfirst')
    session.input(`sleep 0.3; ${say('meanwhile')}`)
    first.close()
    await vi.waitUntil(() => running.list()[0]!.attached === 0)

    const second = await app(dir)
    expect(await second.list()).toMatchObject([{ key: 'term-1', exited: null, meta: { kind: 'terminal' }, attached: 0, program: SH, cwd: root }])
    const again = await follow(second, 'term-1')
    await shows(again, '\nmeanwhile')
    expect([text(again).includes('\nfirst'), again.pid()]).toEqual([true, session.pid()])
    again.input(say('again'))
    await shows(again, '\nagain')
    again.resize(90, 25)
    again.input('stty size\r')
    await shows(again, '25 90')
    expect([again.size(), running.list()[0]!.attached]).toEqual([[90, 25], 1])
  })

  it('is started once, stopped and forgotten', async () => {
    const { dir } = await core()
    const client = await app(dir)
    const session = await shell(client, 'one')
    await expect(shell(client, 'one')).rejects.toThrow('session one already runs')
    expect(session.tryWait()).toBeNull()
    await session.kill()
    await ended(session)
    expect([session.tryWait(), session.lost(), (await client.list())[0]!.exited]).toEqual([false, false, false])
    // One that ended makes way for a new one.
    const next = await shell(client, 'one', 'echo well')
    await ended(next)
    expect([next.tryWait(), text(next)]).toEqual([true, 'well'])
    next.forget()
    expect([await client.list(), text(next), next.tryWait()]).toEqual([[], 'well', true])
  })

  it('keeps the screen it was started with', async () => {
    const { dir } = await core()
    const first = await app(dir)
    const session = await shell(first, 'restored', null, Buffer.from('\x1b[1msaved-one\x1b[0m\r\nsaved-two'))
    const plain = await shell(first, 'plain')
    session.input(say('new'))
    // With the prompt after it, which comes last.
    await until(session, () => /\nnew\n[^]*[$#]$/.test(text(session)))
    expect(text(session)).toMatch(/^saved-one\nsaved-two\n[^]*new/)
    first.close()
    const second = await app(dir)
    const again = await follow(second, 'restored')
    await until(again, () => /\nnew\n[^]*[$#]$/.test(text(again)))
    expect(text(again)).toBe(text(session))
    expect(text(plain)).not.toContain('saved')
  })

  it('that went by the time it is followed is lost', async () => {
    const { dir } = await core()
    const client = await app(dir)
    const session = await shell(client, 'one')
    const listed = (await client.list())[0]!
    session.forget()
    const late = TermSession.kept(client.attach(listed, 80, 24), 'one', Date.now())
    await ended(late)
    expect([late.lost(), late.tryWait()]).toEqual([true, false])
  })

  it('of which there are many needs one listing', async () => {
    const { dir } = await core()
    const first = await app(dir)
    for (let i = 0; i < 6; i++) await shell(first, `t${i}`, `echo here ${i}; sleep 30`)
    first.close()
    const second = await app(dir)
    const sessions = (await second.list()).map((info) => endLater(TermSession.kept(second.attach(info, 80, 24), info.key, info.started)))
    expect(sessions.map((session) => session.key)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5'])
    await Promise.all(sessions.map((session, i) => shows(session, `here ${i}`)))
  })

  it('shows both of two apps the same', async () => {
    const { dir } = await core()
    const [one, two] = [await app(dir), await app(dir)]
    const session = await shell(one, 'shared')
    const other = await follow(two, 'shared')
    other.input(say('both'))
    await Promise.all([shows(session, '\nboth'), shows(other, '\nboth')])
    session.clearKeepLine()
    await Promise.all([session, other].map((each) => until(each, () => !text(each).includes('both'))))
    // One that lets go does not take the other along.
    other.detach()
    session.input(say('still'))
    await shows(session, '\nstill')
  })
})

describe('a connection that drops', () => {
  it('comes back, and nothing is lost', async () => {
    const { core: running, dir } = await core()
    const client = await app(dir)
    const session = await shell(client, 'kept')
    session.input(say('before'))
    await shows(session, '\nbefore')
    const changes: unknown[] = []
    session.on('exit', (how) => changes.push(how))
    cut(running)
    await vi.waitUntil(() => !client['known'])
    // Typed while it is away.
    session.input(say('after'))
    session.resize(100, 30)
    await shows(session, '\nafter')
    expect([session.tryWait(), changes, text(session).includes('\nbefore'), session.size()]).toEqual([null, [], true, [100, 30]])
    // So is a question.
    cut(running)
    await vi.waitUntil(() => !client['known'])
    expect(await client.list()).toHaveLength(1)
    cut(running)
    await vi.waitUntil(() => !client['known'])
    await session.kill()
    await ended(session)
    expect(session.lost()).toBe(false)
  })
})

/** The other end of a connection to a core, without the client's help. */
async function bare(dir: string): Promise<{ link: Link; told: [Told, Buffer][]; output: [number, Buffer][]; closed: () => boolean; socket: net.Socket }> {
  const socket = await open(readInfo(dir)!.endpoint)
  const link = new Link(socket)
  const [told, output]: [[Told, Buffer][], [number, Buffer][]] = [[], []]
  let over = false
  const receiver: Receiver = {
    message: (message, bytes) => void told.push([message as Told, bytes]),
    stream: (_kind, _channel, seq, bytes) => void output.push([seq, bytes]),
    closed: () => (over = true)
  }
  link.follow(receiver)
  return { link, told, output, closed: () => over, socket }
}

describe('who connects', () => {
  it('needs the token, which only this user can read', async () => {
    const { dir } = await core()
    const info = readInfo(dir)!
    expect([info.protocol, info.token.length]).toEqual([PROTOCOL, 64])
    // On Windows the user's own folders are closed to others.
    if (!WINDOWS) expect([dir, infoFile(dir), info.endpoint].map((file) => fs.statSync(file).mode & 0o777)).toEqual([0o700, 0o600, 0o600])
    for (const wrong of [{ token: '0'.repeat(64) }, { token: '' }, { protocol: PROTOCOL + 1 }]) {
      fs.writeFileSync(infoFile(dir), JSON.stringify({ ...info, ...wrong }))
      await expect(connect(dir)).rejects.toThrow('the background core')
    }
    fs.writeFileSync(infoFile(dir), JSON.stringify(info))
    await app(dir)
    // Nothing is done for one that did not say who it is.
    const stranger = await bare(dir)
    stranger.link.send({ op: 'kill', key: 'x' })
    stranger.link.send({ id: 1, op: 'list' })
    await vi.waitUntil(stranger.closed)
    expect(stranger.told.map(([told]) => told)).toEqual([{ op: 'answer', id: 1, error: 'refused' }])
  })

  it('says so soon and briefly', async () => {
    const { dir } = await core()
    const large = await bare(dir)
    large.link.send({ id: 1, op: 'hello', protocol: PROTOCOL, token: 'x'.repeat(100_000) })
    await vi.waitUntil(large.closed)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const silent = await bare(dir)
    await new Promise((resolve) => setImmediate(resolve))
    vi.advanceTimersByTime(5_100)
    vi.useRealTimers()
    await vi.waitUntil(silent.closed)
    expect(large.told).toEqual([])
  })

  it('may be of a later version and say what this core does not know', async () => {
    const { dir } = await core()
    const later = await bare(dir)
    const { token } = readInfo(dir)!
    later.link.send({ id: 1, op: 'hello', protocol: PROTOCOL, token })
    const unknown = Buffer.alloc(17)
    unknown.writeUInt32LE(13, 0)
    unknown.writeUInt8(99, 4)
    later.socket.write(unknown)
    later.link.send({ op: 'sing' })
    later.link.send({ id: 2, op: 'dance' })
    later.link.send({ id: 3, op: 'list' })
    await vi.waitUntil(() => later.told.length === 3)
    expect(later.told.map(([told]) => told)).toMatchObject([{ id: 1, data: {} }, { id: 2, error: expect.any(String) }, { id: 3, data: [] }])
  })

  it('and stops reading is not cut off: it gets the screen when it reads again', { timeout: 180_000 }, async () => {
    // More than is kept for it. The console of Windows passes on some 8,000 lines a second.
    const lines = WINDOWS ? 300_000 : 600_000
    const { dir } = await core()
    const slow = await bare(dir)
    slow.link.trust()
    slow.link.send({ id: 1, op: 'hello', protocol: PROTOCOL, token: readInfo(dir)!.token })
    const client = await app(dir)
    const session = await shell(client, 'flood', `read go; yes 0123456789abcdef | head -n ${lines}; echo flood-over; sleep 30`)
    slow.link.send({ op: 'attach', channel: 7, key: 'flood' })
    await vi.waitUntil(() => slow.told.length === 2)
    slow.socket.pause()
    session.input('\r')
    await shows(session, 'flood-over')
    slow.socket.resume()
    // It says that it read what it got.
    slow.link.stream('ack', 7, (slow.told[1]![0] as { seq: number }).seq)
    await vi.waitUntil(() => slow.told.length === 3)
    expect(slow.output, 'none of what it missed').toEqual([])
    const [screen, bytes] = slow.told[2]!
    expect(screen).toMatchObject({ op: 'screen', channel: 7, cols: 80, rows: 24 })
    const vt = new Vt(80, 24, { images: false, scrollback: 10_000 })
    vt.write(bytes)
    expect(vt.activeLines()).toEqual(session.lines())
    expect(slow.closed()).toBe(false)
  })
})

describe('the core', () => {
  it('of a folder is one, also when two start at once', async () => {
    const dir = folder('c')
    const started = await Promise.allSettled([run(dir), run(dir), run(dir)])
    const running = started.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []))
    cores.push(...running)
    expect(running).toHaveLength(1)
    await expect(run(dir)).rejects.toThrow(`a background core already runs in ${dir}`)
    await app(dir)
    // A pipe of Windows is no file.
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.sock'))).toHaveLength(WINDOWS ? 0 : 1)
  })

  it('takes the place of one that crashed', async () => {
    const dir = folder('c')
    const endpoint = WINDOWS ? newEndpoint(dir) : path.join(dir, 'core-0.sock')
    if (!WINDOWS) fs.writeFileSync(endpoint, '')
    fs.writeFileSync(infoFile(dir), JSON.stringify({ pid: process.pid, protocol: PROTOCOL, version: '1', token: 'old', endpoint }))
    await core(dir)
    await app(dir)
    expect(readInfo(dir)!.token).not.toBe('old')
    expect(fs.existsSync(endpoint)).toBe(false)
  })

  it('has a socket whatever its folder is called', () => {
    for (const dir of [folder('c'), path.join(root, 'ç'.repeat(60))]) expect(Buffer.byteLength(newEndpoint(dir))).toBeLessThan(104)
  })

  it('stops when nothing runs and nobody is connected', async () => {
    const { core: running, dir } = await core(folder('c'), 100)
    const client = await app(dir)
    const session = await shell(client, 'one', 'read line')
    client.close()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(readInfo(dir)).not.toBeNull()
    const again = await app(dir)
    ;(await follow(again, 'one')).input('\r')
    await vi.waitUntil(() => running.list()[0]!.exited)
    expect(readInfo(dir)).not.toBeNull()
    again.close()
    await running.ended
    expect([readInfo(dir), session.lost()]).toEqual([null, false])
  })

  it('ends all it runs when it is told to stop', async () => {
    const { core: running, dir } = await core()
    const client = await app(dir)
    const session = await shell(client, 'one')
    expect(await client.shutdown(true), 'something runs').toBe(false)
    expect(await client.shutdown()).toBe(true)
    await running.ended
    expect(() => process.kill(session.pid()!, 0)).toThrow()
    await expect(connect(dir)).rejects.toThrow('no background core')
  })

  it('forgets what ended and nobody asked about', async () => {
    const { core: running, dir } = await core()
    const client = await app(dir)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const session = await shell(client, 'one', 'exit 0')
    await vi.waitUntil(() => running.list()[0]!.exited)
    vi.advanceTimersByTime(4_000_000)
    expect(running.list()).toHaveLength(1)
    session.detach()
    await vi.waitUntil(() => running.list()[0]!.attached === 0)
    vi.advanceTimersByTime(4_000_000)
    expect(running.list()).toEqual([])
  })
})
