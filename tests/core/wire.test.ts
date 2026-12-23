import { folder, program, root } from './util/sandbox'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Client, connect } from '../../src/core/ptyd/client'
import { type Core, run } from '../../src/core/ptyd/server'
import { prepareWire } from '../../src/core/term/command'
import { processAlive } from '../../src/core/util/process_alive'
import { Lines } from '../../src/core/wire/lines'
import { LocalWire } from '../../src/core/wire/local'
import type { Wire, WireLine } from '../../src/core/wire/wire'

const cores: Core[] = []
const clients: Client[] = []
afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  await Promise.all(cores.splice(0).map((core) => core.stop()))
})

async function core(): Promise<{ core: Core; dir: string }> {
  const dir = folder('c')
  const core = await run(dir)
  cores.push(core)
  return { core, dir }
}
async function app(dir: string): Promise<Client> {
  const client = await connect(dir)
  clients.push(client)
  return client
}

/** Answers each line with it in capitals, after a piece of it; `tick` makes it speak by itself; `bye` ends it. */
const ECHO = program('echo-agent', `
process.stderr.write('warming up\\n')
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  if (line === 'bye') process.exit(3)
  if (line.startsWith('tick')) return setTimeout(() => console.log('tock ' + line.slice(5)), 150)
  console.log('piece ' + line.slice(0, 2))
  console.log(line.toUpperCase())
}).on('close', () => process.exit(0))`)
const command = (args: string[] = []) => prepareWire(ECHO, args, root, [])
const PASSING = ['piece ']

/** What a wire says from now on. */
function heard(wire: Wire): string[] {
  const all: string[] = []
  wire.on('line', ({ side, text }: WireLine) => all.push(side + text))
  return all
}
const start = (client: Client, key = 'w'): Promise<Wire> => client.connectTo(key, { kind: 'agent' }, command(), PASSING)
const resume = async (client: Client, number: number, key = 'w'): Promise<Wire> => client.resume((await client.list()).find((one) => one.key === key)!, number)

describe('lines', () => {
  it('come whole however the output is cut', () => {
    const found: string[] = []
    const lines = new Lines((line) => found.push(line))
    const all = Buffer.from('one\r\n\ntwo ğüş\nthree')
    for (const byte of all) lines.add(Buffer.from([byte]))
    expect(found).toEqual(['one', 'two ğüş'])
    lines.end()
    expect(found).toEqual(['one', 'two ğüş', 'three'])
  })
})

describe('a wire of this process', () => {
  it('passes lines both ways, and tells pieces from what counts', async () => {
    const wire = await LocalWire.start(command(), PASSING)
    const all = heard(wire)
    wire.send('hello')
    await vi.waitUntil(() => all.length === 2)
    expect([all, wire.number, wire.kept]).toEqual([['~piece he', '<HELLO'], 2, false])
    wire.send('bye')
    await vi.waitUntil(() => wire.exited !== null)
    expect([wire.exited, wire.said, wire.lost]).toEqual([false, 'warming up\n', false])
    // Nothing happens any more.
    wire.send('late')
    await wire.kill()
  })

  it('ends by itself when it is told to stop, and what does not is killed', async () => {
    const polite = await LocalWire.start(command(), PASSING)
    await polite.kill()
    await vi.waitUntil(() => polite.exited !== null)
    expect(polite.exited).toBe(true)
    const stubborn = await LocalWire.start(prepareWire(program('stubborn', `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')`), [], root, []), [])
    const all = heard(stubborn)
    await vi.waitUntil(() => all.length === 1)
    await stubborn.kill()
    await vi.waitUntil(() => stubborn.exited !== null)
    expect([stubborn.exited, processAlive(stubborn.pid!)]).toEqual([false, false])
  })

  it('says why a program does not start', async () => {
    expect(() => prepareWire('no-such-agent', [], root, [])).toThrow('there is no program no-such-agent')
    await expect(LocalWire.start({ ...command(), file: '/no/such/file' }, [])).rejects.toThrow('did not start')
  })
})

describe('a wire of the background core', () => {
  it('goes on without the app, and the next one reads on from the line the last had saved', async () => {
    const { core: running, dir } = await core()
    const first = await app(dir)
    const wire = await start(first)
    const all = heard(wire)
    wire.send('one')
    await vi.waitUntil(() => all.includes('<ONE'))
    wire.saved(wire.number)
    wire.send('two')
    wire.send('tick later')
    await vi.waitUntil(() => all.includes('<TWO'))
    expect([all, wire.number]).toEqual([['~piece on', '<ONE', '~piece tw', '<TWO'], 5])
    first.close()
    await vi.waitUntil(() => running.list()[0]!.attached === 0)

    const second = await app(dir)
    expect(await second.list()).toMatchObject([{ key: 'w', wire: true, exited: null, pid: wire.pid }])
    const again = await resume(second, 2)
    const missed = heard(again)
    // Pieces are gone; what the app before it said is told as such.
    await vi.waitUntil(() => missed.includes('<tock later'))
    expect([missed, again.number]).toEqual([['>two', '>tick later', '<TWO', '<tock later'], 6])
    again.send('three')
    await vi.waitUntil(() => missed.includes('<THREE'))
    expect(missed).not.toContain('>three')
  })

  it('says only what the app before it had not said yet', async () => {
    const { dir } = await core()
    const first = await app(dir)
    const wire = await start(first)
    const all = heard(wire)
    // Its answers come after what they answer.
    wire.on('line', ({ text }) => text === 'HELLO' && wire.send('auto one'))
    wire.send('hello')
    await vi.waitUntil(() => all.includes('<AUTO ONE'))
    first.close()

    // The new app works out the same answers from the same lines: the first is there already, the second is not.
    const again = await resume(await app(dir), 0)
    const missed = heard(again)
    again.on('line', ({ text }) => {
      if (text === 'HELLO') for (const say of ['auto one', 'auto two']) again.send(say)
    })
    await vi.waitUntil(() => missed.includes('<AUTO TWO'))
    expect(missed.filter((line) => line === '<AUTO ONE')).toHaveLength(1)
    expect(missed.filter((line) => line.startsWith('>'))).toEqual(['>hello'])
  })

  it('loses nothing when the connection drops', async () => {
    const { core: running, dir } = await core()
    const wire = await start(await app(dir))
    const all = heard(wire)
    wire.send('before')
    await vi.waitUntil(() => all.includes('<BEFORE'))
    wire.send('tick gap')
    running['apps'].forEach((one) => one.link.destroy())
    wire.send('meanwhile')
    await vi.waitUntil(() => all.includes('<MEANWHILE') && all.includes('<tock gap'), { timeout: 5000 })
    expect(all.filter((line) => line === '<MEANWHILE')).toHaveLength(1)
    expect(all.filter((line) => line.startsWith('>'))).toEqual([])
  })

  it('tells of its end, also to who comes later, and that it is gone', async () => {
    const { dir } = await core()
    const client = await app(dir)
    const wire = await start(client)
    await expect(start(client)).rejects.toThrow('session w already runs')
    wire.send('bye')
    await vi.waitUntil(() => wire.exited !== null)
    expect([wire.exited, wire.lost, wire.said]).toEqual([false, false, 'warming up\n'])
    const late = await resume(client, 0)
    await vi.waitUntil(() => late.exited !== null)
    expect([late.exited, late.lost]).toEqual([false, false])
    const [listed] = await client.list()
    late.forget()
    const none = client.resume(listed!, 0)
    await vi.waitUntil(() => none.exited !== null)
    expect(none.lost).toBe(true)
  })
})
